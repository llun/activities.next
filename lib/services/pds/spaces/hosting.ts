import { randomStr } from '@atproto/crypto'
import {
  CLOCK_SKEW_SEC,
  SpaceTokenError,
  createDelegationToken,
  createSpaceCredential,
  parseSpaceToken,
  spaceHostAud,
  verifySpaceToken
} from '@atproto/space'
import { type DidString, type SpaceRef, isValidDid } from '@atproto/syntax'

import {
  type BlueskyPdsDomainConfig,
  isPdsSpacesAllowedDid
} from '@/lib/config/blueskyPds'
import type {
  PdsRepo,
  PdsSpace,
  PdsSpaceMember,
  PdsSpaceNotifyEndpoint
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import {
  MAX_PDS_SPACE_REGISTRATIONS,
  MAX_PDS_SPACE_REGISTRATIONS_PER_HOST,
  PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY
} from '@/lib/services/pds/constants'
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
  PDS_SPACE_STRANGERS,
  type PdsRateLimitResult,
  type PdsSpaceShare,
  consumePdsSpaceConfirmationRateLimit,
  consumePdsSpaceRegistrationRateLimit,
  consumePdsSpaceSyncRateLimit,
  isPdsSpaceRegistrant,
  rememberPdsSpaceRegistrant
} from '@/lib/services/pds/rateLimit'
import { assertPdsRepoAvailable } from '@/lib/services/pds/reads'
import { loadPdsRepoKeypair } from '@/lib/services/pds/serviceProxy'
import { xrpcRateLimitExceededResponse } from '@/lib/services/pds/xrpc'
import { logger } from '@/lib/utils/logger'

import { verifyPdsClientAttestation } from './clientAttestation'
import { resolvePdsSpaceSigningKey } from './didKeys'
import {
  PDS_SPACE_DECISION_ROUNDS,
  PdsSpaceUndecidedError,
  askPdsManagingApp,
  spendPdsSpaceCheck
} from './managedApp'
import { findPdsSpaceAuthority } from './notify'
import {
  type PdsManagingAppAnswer,
  decidePdsSpaceRead,
  hasOwnPdsSpaceShare,
  readPdsManagingApp
} from './policy'
import { PdsSpaceNotFoundError, assertPdsSpaceAuthorityLength } from './ref'
import { requirePdsSpace, withWritableSpaceRepo } from './repo'
import { queuePdsSpaceUpdate } from './syncers'
import { nextPdsSpaceRev } from './writers'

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

// How far ahead a delegation token may expire, so that one that leaks is soon
// worthless and its spent `jti` need not be kept for long. The reference signs
// for a minute and sets no cap.
const MAX_DELEGATION_LIFETIME_SECONDS = 5 * 60

/**
 * The account whose delegation token this is, once the token is good for `ref`
 * here: signed by the account's own key, looked up whoever it is and whether or
 * not the space exists, so that neither the answer nor its time tells a
 * stranger anything about the space. The token is spent.
 */
const requireDelegation = async (
  database: Database,
  req: Request,
  ref: SpaceRef,
  token: string
): Promise<string> => {
  let payload: Awaited<ReturnType<typeof verifySpaceToken>>['payload']
  try {
    const { exp } = parseSpaceToken('delegation', token).payload
    if (
      exp >
      Date.now() / 1000 + MAX_DELEGATION_LIFETIME_SECONDS + CLOCK_SKEW_SEC
    ) {
      throw invalidDelegation('delegation token lifetime is too long')
    }
    payload = (
      await verifySpaceToken('delegation', token, {
        aud: spaceHostAud(ref.spaceDid),
        sub: ref.toString(),
        // Asked for once the token's form, lifetime, audience and space hold.
        getSigningKey: (iss, forceRefresh) => {
          if (!isValidDid(iss)) {
            throw invalidDelegation('delegation token iss is not a DID')
          }
          return resolvePdsSpaceSigningKey(database, req, iss, {
            about: ref.spaceDid,
            forceRefresh
          })
        }
      })
    ).payload
  } catch (error) {
    if (error instanceof PdsError && error.code !== 'BadJwtIss') throw error
    throw invalidDelegation(
      error instanceof SpaceTokenError || error instanceof PdsError
        ? error.message
        : 'Invalid delegation token',
      error
    )
  }
  const unused = await consumeOAuthJti(database, {
    kind: 'space-delegation',
    scope: payload.iss,
    jti: payload.jti,
    windowMs: Math.max(0, payload.exp * 1000 - Date.now()) + 60_000
  })
  if (!unused) {
    throw invalidDelegation('delegation token has already been used')
  }
  return payload.iss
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
  { endpoint: origin, token }: PdsSpaceNotifyEndpoint,
  share: PdsSpaceShare
): Promise<Response | null> => {
  const limit = await consumePdsSpaceConfirmationRateLimit(database, {
    authority: ref.spaceDid,
    space: ref.toString(),
    origin,
    share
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

const tooManyRegistrations = (max: number, where = '') =>
  new PdsError(
    `The space may have ${max} registrations for its updates${where}`,
    'TooManyRegistrations'
  )

export type PdsSpaceSyncAuthorization = {
  credential: string
  /** The space's newest `spaceRev`; absent before its first write. */
  spaceRev?: string
}

// The space as its policy sees the account `did` right now. The member list is
// asked about a space that is not there too, for the same work either way.
const readSpaceFor = async (
  database: Database,
  ref: SpaceRef,
  did: string | undefined
): Promise<{ space: PdsSpace | null; member: PdsSpaceMember | null }> => {
  const space = await database.getPdsSpace({
    did: ref.spaceDid,
    uri: ref.toString()
  })
  const member =
    did === undefined
      ? null
      : await database.getPdsSpaceMember({
          spaceId: space?.id ?? 0,
          memberDid: did
        })
  return { space, member }
}

/**
 * Lets a sync service read a space hosted here: a credential for its
 * `credentialKey` (a P-256 did:key, already checked) signed by the authority,
 * and, with `notify`, a registration for the space's updates until that
 * credential expires. The delegation token says which account asks and the
 * client attestation which app does; the space's policy decides on both
 * (`decidePdsSpaceRead`), and an account it refuses hears `SpaceNotFound`, as
 * about a space that does not exist. A request with neither reads a space that
 * is open to all. A managed space's app is asked with nothing locked, and the
 * space read again once it answered; when it does not, nobody is refused and
 * nothing withdrawn (`PdsSpaceUndecidedError`).
 *
 * The caller has no session, so only an authorised call spends the space's
 * budgets (its caller's share of them, `PdsSpaceShare`), is written, or makes
 * this server call the endpoint, and only for one that is not registered or has
 * lapsed: `TooManyRegistrations` when the space, or the endpoint's host in it,
 * has all it may. A `Response` is a spent budget's 429. The policy is asked
 * again with the space's row held as the registration is stored, where an app's
 * answer counts only if the space still names that app.
 *
 * A refused account or app also withdraws the registration it made before, when
 * the request names it, so a sync service whose access ended is told nothing
 * more. A credential given before is good until it expires, 10 minutes at most.
 */
export const authorizePdsSpaceSync = async (
  database: Database,
  req: Request,
  pdsDomain: BlueskyPdsDomainConfig,
  {
    ref,
    credentialKey,
    delegationToken,
    clientAttestation,
    notify
  }: {
    ref: SpaceRef
    credentialKey: DidString
    delegationToken?: string
    clientAttestation?: string
    notify?: PdsSpaceNotifyEndpoint
  }
): Promise<PdsSpaceSyncAuthorization | Response> => {
  await requirePdsSpaceHost(database, pdsDomain, ref)
  // Told to anyone: a sync service that missed the deletion notice learns of it
  // here.
  const deleted = () => new PdsError('Space has been deleted', 'SpaceDeleted')
  const existing = await database.getPdsSpace({
    did: ref.spaceDid,
    uri: ref.toString()
  })
  if (existing && existing.deletedAt !== null) throw deleted()

  // Empty is absent, as on the reference.
  const did = delegationToken
    ? await requireDelegation(database, req, ref, delegationToken)
    : undefined
  const clientId = clientAttestation
    ? await verifyPdsClientAttestation(database, req, clientAttestation, {
        audience: spaceHostAud(ref.spaceDid),
        about: ref.spaceDid
      })
    : undefined
  // An account hosted here that may not use Spaces is nobody to a space.
  const isServed =
    did === undefined ||
    (await findPdsSpaceAuthority(database, did)) !== 'unserved'
  const decideWith = (answer: PdsManagingAppAnswer | null) =>
    decidePdsSpaceRead({ authorityDid: ref.spaceDid, did }, clientId, answer)
  // A sync service may use one endpoint and token for several accounts: only
  // one that registered them takes the registration with it.
  const withdraw = async (spaceId: number) => {
    const endpoint = notify && toPublicHttpsOrigin(notify.endpoint)
    if (!endpoint) return
    const registration = { spaceId, endpoint, token: notify.token }
    if (await isPdsSpaceRegistrant(database, { ...registration, did })) {
      await database.deletePdsSpaceNotifyRegistration(registration)
    }
  }

  // Kept from one decision of this call to the next.
  let answer: PdsManagingAppAnswer | null = null
  let asked = 0
  const requireRead = async () => {
    for (;;) {
      const { space, member } = await readSpaceFor(database, ref, did)
      if (space && space.deletedAt !== null) throw deleted()
      const decision =
        space && isServed
          ? decideWith(answer)(space.policy, member)
          : 'accountRefused'
      if (space && decision === 'allowed') return { space, member }
      const managingApp = readPdsManagingApp(space?.policy ?? null)
      if (decision === 'unanswered' && managingApp !== null) {
        if (asked === PDS_SPACE_DECISION_ROUNDS) {
          throw new PdsSpaceUndecidedError()
        }
        asked += 1
        answer = await askPdsManagingApp(database, req, {
          ref,
          did,
          clientId,
          managingApp
        })
        // The call can take seconds: the account may be gone since.
        await requirePdsSpaceHost(database, pdsDomain, ref)
        continue
      }
      // Asked about a space that is not there too, for the same work either way.
      await withdraw(space?.id ?? 0)
      if (decision === 'appRefused') {
        throw new PdsError(
          'Application not authorized for this space',
          'AppNotAuthorized'
        )
      }
      if (asked === 0 && did !== ref.spaceDid) {
        await spendPdsSpaceCheck(database, req, { ref, did })
      }
      throw new PdsSpaceNotFoundError()
    }
  }
  const { space, member } = await requireRead()

  const share: PdsSpaceShare =
    did === ref.spaceDid
      ? null
      : did && hasOwnPdsSpaceShare(space.policy, member)
        ? did
        : PDS_SPACE_STRANGERS
  const limit = await consumePdsSpaceSyncRateLimit(database, {
    space: space.uri,
    share
  })
  if (!limit.allowed) return tooMany(limit)

  const registration = notify && toRegistration(notify)
  // The others leave some places for the authority's own sync services.
  const [max, maxPerHost] =
    share === null
      ? [MAX_PDS_SPACE_REGISTRATIONS, MAX_PDS_SPACE_REGISTRATIONS]
      : [
          MAX_PDS_SPACE_REGISTRATIONS - PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY,
          MAX_PDS_SPACE_REGISTRATIONS_PER_HOST
        ]
  if (registration) {
    if (share !== null) {
      const spent = await consumePdsSpaceRegistrationRateLimit(database, {
        space: space.uri,
        share
      })
      if (!spent.allowed) return tooMany(spent)
    }
    if (
      !(await database.hasPdsSpaceNotifyRegistration({
        spaceId: space.id,
        ...registration
      }))
    ) {
      const live = { spaceId: space.id }
      if ((await database.countPdsSpaceNotifyRegistrations(live)) >= max) {
        throw tooManyRegistrations(max)
      }
      const { endpoint } = registration
      if (
        share !== null &&
        (await database.countPdsSpaceNotifyRegistrations({
          ...live,
          endpoint
        })) >= maxPerHost
      ) {
        throw tooManyRegistrations(maxPerHost, ' at one address')
      }
      const refusal = await confirmRegistration(
        database,
        ref,
        registration,
        share
      )
      if (refusal) return refusal
      // The call above can take seconds: the account may be gone since.
      await requirePdsSpaceHost(database, pdsDomain, ref)
    }
  }

  const credential = await createSpaceCredential({
    iss: ref.spaceDid,
    sub: ref.toString(),
    keyId: credentialKey,
    keypair: await loadPdsRepoKeypair(database, ref.spaceDid)
  })
  if (registration) {
    const { exp } = parseSpaceToken('credential', credential).payload
    const register = () =>
      database.putPdsSpaceNotifyRegistration({
        spaceId: space.id,
        ...registration,
        expiresAt: exp * 1000,
        maxRegistrations: max,
        maxRegistrationsPerEndpoint: maxPerHost,
        reader: {
          did,
          mayRead: (policy, reader) => {
            const decision = decideWith(answer)(policy, reader)
            return decision === 'unanswered' ? decision : decision === 'allowed'
          }
        }
      })
    let registered = await register()
    if (registered === 'forbidden' || registered === 'unanswered') {
      // Decided again by the policy as it is now, which also says why not.
      await requireRead()
      registered = await register()
    }
    if (registered === 'notFound') throw deleted()
    if (registered === 'forbidden') throw new PdsSpaceNotFoundError()
    if (registered === 'unanswered') throw new PdsSpaceUndecidedError()
    if (registered === 'full') throw tooManyRegistrations(max)
    await rememberPdsSpaceRegistrant(database, {
      spaceId: space.id,
      ...registration,
      did
    })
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
