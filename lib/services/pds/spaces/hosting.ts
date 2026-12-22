import { randomStr } from '@atproto/crypto'
import {
  SpaceTokenError,
  createDelegationToken,
  createSpaceCredential,
  parseSpaceToken,
  spaceHostAud,
  verifySpaceToken
} from '@atproto/space'
import type { DidString, SpaceRef } from '@atproto/syntax'

import {
  type BlueskyPdsDomainConfig,
  isPdsSpacesAllowedDid
} from '@/lib/config/blueskyPds'
import type {
  PdsRepo,
  PdsSpaceNotifyEndpoint
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { MAX_PDS_SPACE_REGISTRATIONS } from '@/lib/services/pds/constants'
import {
  PdsError,
  PdsRepoNotFoundError,
  PdsRepoUnavailableError
} from '@/lib/services/pds/errors'
import { consumeOAuthJti } from '@/lib/services/pds/oauth/jti'
import {
  outsideServiceFetch,
  toPublicHttpsOrigin
} from '@/lib/services/pds/outsideService'
import {
  type PdsRateLimitResult,
  consumePdsSpaceConfirmationRateLimit,
  consumePdsSpaceSyncRateLimit
} from '@/lib/services/pds/rateLimit'
import { assertPdsRepoAvailable } from '@/lib/services/pds/reads'
import { loadPdsRepoKeypair } from '@/lib/services/pds/serviceProxy'
import { xrpcRateLimitExceededResponse } from '@/lib/services/pds/xrpc'
import { logger } from '@/lib/utils/logger'

import { PdsSpaceNotFoundError, assertPdsSpaceAuthorityLength } from './ref'
import { nextPdsSpaceRev, requirePdsSpace, withWritableSpaceRepo } from './repo'
import { queuePdsSpaceUpdate } from './syncers'

// The space host: what an account's PDS does for the spaces the account is the
// authority of. It gives a sync service that an account sent (a delegation
// token) a credential to read the space with, registers where to tell it about
// updates, and tracks the space's writers. The order of the checks and the
// error names are the reference PDS's unless a comment says otherwise. Tokens,
// credentials, endpoints, challenges and space URIs are never logged.

const CONFIRM_METHOD = 'com.atproto.space.confirmRegistration'
const CONFIRM_TIMEOUT_MS = 10_000
// The answer is one short string.
const CONFIRM_MAX_BODY_BYTES = 16 * 1024

/**
 * A token that says `did` lets its bearer ask `ref`'s authority, on whichever
 * server that is, for a credential to read the space: good once, for a minute.
 */
export const createPdsSpaceDelegationToken = async (
  database: Database,
  { did, ref }: { did: string; ref: SpaceRef }
): Promise<string> => {
  assertPdsSpaceAuthorityLength(ref)
  return createDelegationToken({
    iss: did as DidString,
    sub: ref.toString(),
    aud: spaceHostAud(ref.spaceDid),
    keypair: await loadPdsRepoKeypair(database, did)
  })
}

/**
 * The repo of `ref`'s authority, when this domain hosts its spaces: one that
 * is not here, or that `spaces.allowDids` does not list, is `SpaceNotFound`
 * like a space nobody made; one turned off or taken down is `RepoDeactivated`
 * or `RepoTakendown`.
 */
export const requirePdsSpaceHost = async (
  database: Database,
  pdsDomain: BlueskyPdsDomainConfig,
  ref: SpaceRef
): Promise<PdsRepo> => {
  if (!isPdsSpacesAllowedDid(pdsDomain, ref.spaceDid)) {
    throw new PdsSpaceNotFoundError()
  }
  try {
    return await assertPdsRepoAvailable(database, {
      did: ref.spaceDid,
      domain: pdsDomain.domain
    })
  } catch (error) {
    if (
      error instanceof PdsRepoNotFoundError ||
      (error instanceof PdsRepoUnavailableError &&
        error.repoStatus === 'deleted')
    ) {
      throw new PdsSpaceNotFoundError()
    }
    throw error
  }
}

const invalidDelegation = (message: string, cause?: unknown) =>
  new PdsError(message, 'InvalidDelegationToken', 400, { cause })

/**
 * Refuses the request unless its delegation token lets it read `ref` here.
 * Every space here is a personal space, which only its authority reads, so no
 * token, or a well-formed one another account issued, is `SpaceNotFound`:
 * before that account's key is looked up (the reference looks it up first) and
 * whether or not the space exists. The authority's own token is checked with
 * its key in `host`, and spent.
 */
const requireAuthorityDelegation = async (
  database: Database,
  host: PdsRepo,
  ref: SpaceRef,
  token: string | undefined
): Promise<void> => {
  if (!token) throw new PdsSpaceNotFoundError()
  let payload: Awaited<ReturnType<typeof verifySpaceToken>>['payload']
  try {
    payload = (
      await verifySpaceToken('delegation', token, {
        aud: spaceHostAud(ref.spaceDid),
        sub: ref.toString(),
        // Asked for once the token's form, lifetime, audience and space hold.
        getSigningKey: async (iss) => {
          if (iss !== ref.spaceDid) throw new PdsSpaceNotFoundError()
          return host.signingKeyDid
        }
      })
    ).payload
  } catch (error) {
    if (error instanceof PdsError) throw error
    throw invalidDelegation(
      error instanceof SpaceTokenError
        ? error.message
        : 'Invalid delegation token',
      error
    )
  }
  const unused = await consumeOAuthJti(database, {
    kind: 'space-delegation',
    scope: ref.spaceDid,
    jti: payload.jti,
    windowMs: Math.max(0, payload.exp * 1000 - Date.now()) + 60_000
  })
  if (!unused) {
    throw invalidDelegation('delegation token has already been used')
  }
}

const tooMany = (limit: PdsRateLimitResult) =>
  xrpcRateLimitExceededResponse(limit.retryAfterSeconds, false, limit)

const readChallenge = (body: string): unknown => {
  try {
    return (JSON.parse(body) as { challenge?: unknown } | null)?.challenge
  } catch {
    return undefined
  }
}

// Only a code, never the error: its message can name the endpoint's host.
const notConfirmed = (reason: string) => {
  logger.info({
    message: 'A Spaces notification endpoint was not confirmed',
    reason
  })
  return new PdsError(
    'Notify endpoint did not confirm the registration',
    'RegistrationNotConfirmed'
  )
}

// The registration as it is confirmed, stored and later called: by its origin,
// so two spellings of one address are one registration. No call is ever made
// for an address that is not public https.
const toRegistration = ({
  endpoint,
  token
}: PdsSpaceNotifyEndpoint): PdsSpaceNotifyEndpoint => {
  const origin = toPublicHttpsOrigin(endpoint)
  if (!origin) throw notConfirmed('unsupported address')
  return { endpoint: origin, token }
}

/**
 * Asks the endpoint whether it issued the token for this space: it must echo a
 * random challenge, so nobody can register an address that does not want the
 * notices. One call, with no redirect. A 429 is the answer once the budget is
 * spent.
 */
const confirmRegistration = async (
  database: Database,
  ref: SpaceRef,
  { endpoint: origin, token }: PdsSpaceNotifyEndpoint
): Promise<Response | null> => {
  const limit = await consumePdsSpaceConfirmationRateLimit(database, {
    authority: ref.spaceDid,
    space: ref.toString(),
    origin
  })
  if (!limit.allowed) return tooMany(limit)

  const challenge = randomStr(16, 'base32')
  const answer = await outsideServiceFetch({
    url: `${origin}/xrpc/${CONFIRM_METHOD}`,
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ space: ref.toString(), token, challenge }),
    maxRedirects: 0,
    allowCrossHostRedirects: false,
    maxBodyBytes: CONFIRM_MAX_BODY_BYTES,
    timeoutInMilliseconds: CONFIRM_TIMEOUT_MS,
    // One deadline for the whole call: the timeout above is per phase.
    signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS)
  }).catch((error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code
    throw notConfirmed(typeof code === 'string' ? code : 'request failed')
  })
  if (answer.statusCode !== 200) {
    throw notConfirmed(`status ${answer.statusCode}`)
  }
  if (readChallenge(answer.body) !== challenge) {
    throw notConfirmed('challenge not echoed')
  }
  return null
}

const tooManyRegistrations = () =>
  new PdsError(
    `The space may have ${MAX_PDS_SPACE_REGISTRATIONS} registrations for its updates`,
    'TooManyRegistrations'
  )

export type PdsSpaceSyncAuthorization = {
  credential: string
  /** The space's newest `spaceRev`; absent before its first write. */
  spaceRev?: string
}

/**
 * Lets a sync service read a space hosted here: a credential for its
 * `credentialKey` (a P-256 did:key, already checked) signed by the authority,
 * and, with `notify`, a registration for the space's updates until that
 * credential expires. The caller has no session, so everything that costs
 * nothing is checked first; only an authorised call spends the space's budget,
 * is written, or makes this server call the endpoint, and only for one that is
 * not registered or has lapsed: `TooManyRegistrations` when the space has
 * `MAX_PDS_SPACE_REGISTRATIONS` others. A `Response` is a spent budget's 429.
 *
 * The reference also withdraws a refused request's registration. Not here: the
 * one account a personal space allows cannot lose access, and anyone may send a
 * request that is refused.
 */
export const authorizePdsSpaceSync = async (
  database: Database,
  pdsDomain: BlueskyPdsDomainConfig,
  {
    ref,
    credentialKey,
    delegationToken,
    notify
  }: {
    ref: SpaceRef
    credentialKey: DidString
    delegationToken?: string
    notify?: PdsSpaceNotifyEndpoint
  }
): Promise<PdsSpaceSyncAuthorization | Response> => {
  const host = await requirePdsSpaceHost(database, pdsDomain, ref)
  const space = await database.getPdsSpace({
    did: ref.spaceDid,
    uri: ref.toString()
  })
  // Told to anyone: a sync service that missed the deletion notice learns of it
  // here.
  const deleted = () => new PdsError('Space has been deleted', 'SpaceDeleted')
  if (space && space.deletedAt !== null) throw deleted()
  await requireAuthorityDelegation(database, host, ref, delegationToken)
  if (!space) throw new PdsSpaceNotFoundError()

  const limit = await consumePdsSpaceSyncRateLimit(database, space.uri)
  if (!limit.allowed) return tooMany(limit)

  const registration = notify && toRegistration(notify)
  if (
    registration &&
    !(await database.hasPdsSpaceNotifyRegistration({
      spaceId: space.id,
      ...registration
    }))
  ) {
    if (
      (await database.countPdsSpaceNotifyRegistrations({
        spaceId: space.id
      })) >= MAX_PDS_SPACE_REGISTRATIONS
    ) {
      throw tooManyRegistrations()
    }
    const refusal = await confirmRegistration(database, ref, registration)
    if (refusal) return refusal
    // The call above can take seconds: the account may be gone since.
    await requirePdsSpaceHost(database, pdsDomain, ref)
  }

  const credential = await createSpaceCredential({
    iss: ref.spaceDid,
    sub: ref.toString(),
    keyId: credentialKey,
    keypair: await loadPdsRepoKeypair(database, ref.spaceDid)
  })
  if (registration) {
    const { exp } = parseSpaceToken('credential', credential).payload
    const registered = await database.putPdsSpaceNotifyRegistration({
      spaceId: space.id,
      ...registration,
      expiresAt: exp * 1000,
      maxRegistrations: MAX_PDS_SPACE_REGISTRATIONS
    })
    if (registered === 'notFound') throw deleted()
    if (registered === 'full') throw tooManyRegistrations()
  }
  // Read after registering, so every later update is notified.
  const spaceRev = await database.getPdsSpaceRev({ spaceId: space.id })
  return { credential, spaceRev: spaceRev ?? undefined }
}

/**
 * Takes `writerDid` out of the writers of the account's own space at `ref`: a
 * listing reports the removal from then on, the space's sync services are told,
 * and a later write puts it back. An account that is not one of its writers
 * changes nothing.
 */
export const removePdsSpaceWriterForAccount = async (
  database: Database,
  { did, ref, writerDid }: { did: string; ref: SpaceRef; writerDid: string }
): Promise<void> => {
  const update = await withWritableSpaceRepo(database, did, async () => {
    const space = await requirePdsSpace(database, did, ref)
    return database.removePdsSpaceWriter({
      spaceId: space.id,
      writerDid,
      nextSpaceRev: nextPdsSpaceRev
    })
  })
  // Outside the repo lock, as after a commit.
  await queuePdsSpaceUpdate(database, update)
}
