import { oauthClientIdDiscoverableSchema } from '@atproto/oauth-types'
import {
  CLIENT_ATTESTATION_TYP,
  CLOCK_SKEW_SEC,
  parseSpaceToken
} from '@atproto/space'
import type { JWK } from 'jose'

import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import {
  readClientJwks,
  readPdsOAuthClient
} from '@/lib/services/pds/oauth/clientMetadata'
import {
  PdsOAuthClientUnavailableError,
  PdsOAuthError
} from '@/lib/services/pds/oauth/errors'
import { verifyJwtWithJwk } from '@/lib/services/pds/oauth/jose'
import { consumeOAuthJti } from '@/lib/services/pds/oauth/jti'
import {
  checkPdsSpaceLookupRateLimit,
  consumePdsSpaceLookupHostRateLimit,
  consumePdsSpaceLookupRateLimit
} from '@/lib/services/pds/rateLimit'

import { MAX_CLIENT_ID_LENGTH } from './policy'
import { PdsRememberedKeys, PdsSpaceLookupLimitError } from './rememberedKeys'

// Which app asks for a credential, when a space lets in only some: the app
// signs a token with a key of the JWKS its client metadata publishes, so a
// client id is proven and not only claimed. The token is never logged.

// The algorithms a client's keys may use, as for signing in.
const ALGS = ['ES256', 'ES256K']
// The reference signs for a minute and sets no cap.
const MAX_LIFETIME_SECONDS = 5 * 60

// Of the keys an app publishes, how many are kept, and how long one may be: its
// document is its own to fill.
const MAX_KEYS = 20
const MAX_KEY_LENGTH = 512

type ClientKeys = {
  keys: JWK[]
  /** Where they were read, when not in the app's document. */
  at: { host: string } | null
}

// Read again at most once a minute for a key the app does not publish: anyone
// can sign with one.
const remembered = new PdsRememberedKeys<ClientKeys>({
  max: 5_000,
  refreshEveryMs: 60 * 1000
})

/** Test helper: forget every remembered client's keys. */
export const resetPdsClientKeyCacheForTests = (): void => {
  remembered.clear()
}

const invalid = (message: string, cause?: unknown) =>
  new PdsError(message, 'InvalidClientAttestation', 400, { cause })

// An app whose document can be read, and a name of a length to remember and log.
const isClientId = (iss: unknown): iss is string => {
  if (
    typeof iss !== 'string' ||
    iss.length > MAX_CLIENT_ID_LENGTH ||
    !iss.startsWith('https://')
  ) {
    return false
  }
  try {
    return oauthClientIdDiscoverableSchema.safeParse(iss).success
  } catch {
    // The schema throws for what is not a URL.
    return false
  }
}

const parse = (token: string) => {
  try {
    return parseSpaceToken('clientAttestation', token)
  } catch (error) {
    throw invalid('Malformed client attestation', error)
  }
}

// What checks a signature of `ALGS`, and nothing else a document may carry.
const toSigningKeys = (keys: JWK[]): JWK[] | null => {
  const usable = keys
    .filter(({ kty }) => kty === 'EC')
    .map(({ kty, crv, x, y, kid, alg, use }): JWK =>
      JSON.parse(JSON.stringify({ kty, crv, x, y, kid, alg, use }))
    )
    .filter((key) => JSON.stringify(key).length <= MAX_KEY_LENGTH)
    .slice(0, MAX_KEYS)
  return usable.length > 0 ? usable : null
}

// The client's keys now, null for none, or undefined when its site could not
// say. Its document may name another host for its keys, which is counted too:
// `PdsSpaceLookupLimitError` when that one has no lookup left.
const readKeys = async (
  database: Database,
  req: Request,
  clientId: string
): Promise<ClientKeys | null | undefined> => {
  try {
    const client = await readPdsOAuthClient(clientId)
    const { jwks, jwks_uri: uri } = client.metadata
    const at = !jwks && uri ? { host: new URL(uri).hostname } : null
    if (at) {
      const limit = await consumePdsSpaceLookupHostRateLimit(database, req, at)
      if (!limit.allowed) throw new PdsSpaceLookupLimitError(limit)
    }
    const published = await readClientJwks(client)
    if (!published) return undefined
    const keys = toSigningKeys(published)
    return keys && { keys, at }
  } catch (error) {
    // Its own log line says why.
    if (error instanceof PdsOAuthClientUnavailableError) return undefined
    if (error instanceof PdsOAuthError) return null
    throw error
  }
}

// The one key the token names, or the only one that could have signed it.
const findKey = (
  known: ClientKeys | null,
  { alg, kid }: { alg: string; kid?: unknown }
): JWK | null => {
  const matches = (known?.keys ?? []).filter(
    (key) =>
      (kid === undefined || key.kid === kid) &&
      (key.alg === undefined || key.alg === alg) &&
      (key.use === undefined || key.use === 'sig')
  )
  return matches.length === 1 ? matches[0] : null
}

/**
 * The client id a client attestation proves for the space host `audience`, or
 * `400 InvalidClientAttestation`: a token of its own type, issued by and about
 * the client id, for this space host alone, good for a few minutes and for one
 * call, signed by a key the client publishes. The client is a discoverable
 * https one: a loopback client has no keys, so nothing proves it.
 *
 * Its keys are remembered (`PdsRememberedKeys`); each read spends one of the
 * lookups of the client address behind `req`, of the account the call is
 * `about` and of the app's host. Once they are gone, a token that does not
 * verify is the same 429 whether or not the app is remembered.
 */
export const verifyPdsClientAttestation = async (
  database: Database,
  req: Request,
  token: string,
  { audience, about }: { audience: string; about: string }
): Promise<string> => {
  const { header, payload } = parse(token)
  const { alg } = header
  const { iss: clientId, aud, exp, jti } = payload
  if (!ALGS.includes(alg)) throw invalid('Unsupported client attestation alg')
  if (!isClientId(clientId)) {
    throw invalid('Client attestation issuer is not a client_id')
  }
  if (aud !== audience) {
    throw invalid('Client attestation is not for this space host')
  }
  const now = Date.now() / 1000
  if (exp <= now - CLOCK_SKEW_SEC) throw invalid('Client attestation expired')
  if (exp > now + MAX_LIFETIME_SECONDS + CLOCK_SKEW_SEC) {
    throw invalid('Client attestation lifetime is too long')
  }

  const at = { host: new URL(clientId).hostname }
  const check = (known: ClientKeys | null) =>
    checkPdsSpaceLookupRateLimit(database, req, about, [
      at,
      ...(known?.at ? [known.at] : [])
    ])
  const refuse = async (message: string, cause?: unknown) => {
    const refusal = await check(known)
    return refusal
      ? new PdsSpaceLookupLimitError(refusal)
      : invalid(message, cause)
  }
  const resolve = (forceRefresh: boolean) =>
    remembered.resolve(clientId, {
      forceRefresh,
      spend: () => consumePdsSpaceLookupRateLimit(database, req, about, at),
      check,
      read: () => readKeys(database, req, clientId)
    })
  const known = await resolve(false)
  // Read again once for a key not seen before: the client may have added it.
  const key =
    known && (findKey(known, header) ?? findKey(await resolve(true), header))
  if (!key) throw await refuse('Could not resolve a key of the client')
  try {
    await verifyJwtWithJwk(token, key, { alg, typ: CLIENT_ATTESTATION_TYP })
  } catch (error) {
    throw await refuse('Invalid client attestation signature', error)
  }

  const unused = await consumeOAuthJti(database, {
    kind: 'space-attestation',
    scope: clientId,
    jti,
    windowMs: Math.max(0, exp * 1000 - Date.now()) + 60_000
  })
  if (!unused) throw invalid('Client attestation has already been used')
  return clientId
}
