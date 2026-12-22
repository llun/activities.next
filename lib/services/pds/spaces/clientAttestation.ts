import {
  CLIENT_ATTESTATION_TYP,
  CLOCK_SKEW_SEC,
  parseSpaceToken
} from '@atproto/space'
import type { JWK } from 'jose'

import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import {
  getClientJwks,
  resolvePdsOAuthClient
} from '@/lib/services/pds/oauth/clientMetadata'
import { verifyJwtWithJwk } from '@/lib/services/pds/oauth/jose'
import { consumeOAuthJti } from '@/lib/services/pds/oauth/jti'
import { consumePdsSpaceLookupRateLimit } from '@/lib/services/pds/rateLimit'

import { PdsSpaceLookupLimitError } from './didKeys'

// Which app asks for a credential, when a space lets in only some: the app
// signs a token with a key of the JWKS its client metadata publishes, so a
// client id is proven and not only claimed. The token is never logged.

// The algorithms a client's keys may use, as for signing in.
const ALGS = ['ES256', 'ES256K']
// The reference signs for a minute and sets no cap.
const MAX_LIFETIME_SECONDS = 5 * 60

const FOUND_TTL_MS = 10 * 60 * 1000
const MISSING_TTL_MS = 60 * 1000
// Entries are dropped oldest first past this.
const MAX_CACHED_CLIENTS = 500

const cache = new Map<string, { keys: JWK[]; expiresAt: number }>()

/** Test helper: forget every remembered client's keys. */
export const resetPdsClientKeyCacheForTests = (): void => {
  cache.clear()
}

const invalid = (message: string, cause?: unknown) =>
  new PdsError(message, 'InvalidClientAttestation', 400, { cause })

const parse = (token: string) => {
  try {
    return parseSpaceToken('clientAttestation', token)
  } catch (error) {
    throw invalid('Malformed client attestation', error)
  }
}

const readKeys = async (clientId: string): Promise<JWK[]> => {
  try {
    return await getClientJwks(await resolvePdsOAuthClient(clientId))
  } catch {
    // Its own log line says why.
    return []
  }
}

/**
 * The client's published keys, remembered for 10 minutes (none, for one). Each
 * read spends one of the lookups of the client address behind `req`, and of
 * the account the call is `about`.
 */
const resolveKeys = async (
  database: Database,
  req: Request,
  clientId: string,
  { about, forceRefresh }: { about: string; forceRefresh: boolean }
): Promise<JWK[]> => {
  const entry = cache.get(clientId)
  if (entry && entry.expiresAt > Date.now() && !forceRefresh) return entry.keys
  const limit = await consumePdsSpaceLookupRateLimit(database, req, about)
  if (!limit.allowed) throw new PdsSpaceLookupLimitError(limit)
  const keys = await readKeys(clientId)
  cache.delete(clientId)
  if (cache.size >= MAX_CACHED_CLIENTS) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(clientId, {
    keys,
    expiresAt: Date.now() + (keys.length > 0 ? FOUND_TTL_MS : MISSING_TTL_MS)
  })
  return keys
}

// The one key the token names, or the only one that could have signed it.
const findKey = (
  keys: JWK[],
  { alg, kid }: { alg: string; kid?: unknown }
): JWK | null => {
  const matches = keys.filter(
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
  if (typeof clientId !== 'string' || !clientId.startsWith('https://')) {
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

  const find = async (forceRefresh: boolean) =>
    findKey(
      await resolveKeys(database, req, clientId, { about, forceRefresh }),
      header
    )
  // Read again once for a key not seen before: the client may have added it.
  const key =
    (await find(false)) ??
    (cache.get(clientId)?.keys.length ? await find(true) : null)
  if (!key) throw invalid('Could not resolve a key of the client')
  try {
    await verifyJwtWithJwk(token, key, { alg, typ: CLIENT_ATTESTATION_TYP })
  } catch (error) {
    throw invalid('Invalid client attestation signature', error)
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
