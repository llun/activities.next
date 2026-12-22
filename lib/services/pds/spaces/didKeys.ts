import { parseDidKey } from '@atproto/crypto'

import type { Database } from '@/lib/database/types'
import { MAX_PDS_SPACE_DID_LENGTH } from '@/lib/services/pds/constants'
import { PdsError } from '@/lib/services/pds/errors'
import { toDidKey } from '@/lib/services/pds/keys'
import { getMovedToHost } from '@/lib/services/pds/moved'
import {
  OUTSIDE_SERVICE_TIMEOUT_MS,
  findDidDocumentEntry,
  isResolvableDid,
  isTransientStatus,
  readDidWebDocument
} from '@/lib/services/pds/outsideService'
import { PlcDirectoryError, getPlcData } from '@/lib/services/pds/plc'
import {
  type PdsRateLimitResult,
  consumePdsSpaceLookupRateLimit
} from '@/lib/services/pds/rateLimit'
import { xrpcRateLimitExceededResponse } from '@/lib/services/pds/xrpc'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// The `#atproto` signing key of any DID, to check what a space's authority
// or a member signed (a space credential, a delegation token, a service-auth
// token). Every lookup goes through `safeRemoteFetch` (https, public addresses,
// no redirects, a body cap and a deadline) and is counted against the calling
// client and the account the call is about.

const FOUND_TTL_MS = 10 * 60 * 1000
const MISSING_TTL_MS = 60 * 1000
// How long after it was last read a key still counts while the directory or
// host fails: long enough for a short outage not to refuse every space
// credential and notice, short enough that a replaced key stops soon.
const STALE_KEY_MS = 60 * 60 * 1000
// Entries are dropped oldest first past this.
const MAX_CACHED_KEYS = 10_000

const KEY_TYPES = new Set([
  'Multikey',
  'EcdsaSecp256r1VerificationKey2019',
  'EcdsaSecp256k1VerificationKey2019'
])

// shortcut: one cache per process, so each instance does its own lookups; move it to the database if lookups show up in the PLC directory's limits.
const cache = new Map<
  string,
  { key: string | null; readAt: number; expiresAt: number }
>()

/** Test helper: forget every remembered key. */
export const resetPdsDidKeyCacheForTests = (): void => {
  cache.clear()
}

/** The key lookups a call may cause are spent; answered as a 429. */
export class PdsSpaceLookupLimitError extends PdsError {
  constructor(readonly limit: PdsRateLimitResult) {
    super('Rate limit exceeded', 'RateLimitExceeded', 429)
  }

  toResponse(isHead = false): Response {
    return xrpcRateLimitExceededResponse(
      this.limit.retryAfterSeconds,
      isHead,
      this.limit
    )
  }
}

const readWebKey = async (did: string): Promise<string | null> => {
  const document = await readDidWebDocument(did)
  const method =
    document && findDidDocumentEntry(document, 'verificationMethod', 'atproto')
  if (
    !method ||
    typeof method.type !== 'string' ||
    !KEY_TYPES.has(method.type) ||
    typeof method.publicKeyMultibase !== 'string'
  ) {
    return null
  }
  return toDidKey({
    type: method.type,
    publicKeyMultibase: method.publicKeyMultibase
  })
}

const readPlcKey = async (did: string): Promise<string | null> => {
  const data = await getPlcData(did, { timeoutMs: OUTSIDE_SERVICE_TIMEOUT_MS })
  const key = data.did === did ? data.verificationMethods.atproto : null
  return typeof key === 'string' ? key : null
}

// The directory's word that it has no such DID, or no longer.
const isPlcRefusal = (error: unknown) =>
  error instanceof PlcDirectoryError &&
  error.statusCode >= 400 &&
  !isTransientStatus(error.statusCode)

// The DID's key now, null when it has none that can be used, or `undefined`
// when nobody could say (the directory or host is down).
const readRemoteKey = async (
  did: string
): Promise<string | null | undefined> => {
  let key: string | null
  try {
    key = await (did.startsWith('did:web:') ? readWebKey(did) : readPlcKey(did))
  } catch (error) {
    logger.info({
      message: 'An atproto signing key could not be read',
      did,
      err: toLoggableError(error)
    })
    return isPlcRefusal(error) ? null : undefined
  }
  try {
    // Throws for a key of a curve atproto does not sign with.
    if (key) parseDidKey(key)
    return key
  } catch {
    return null
  }
}

const remember = (
  did: string,
  key: string | null,
  { readAt, ttlMs }: { readAt: number; ttlMs: number }
) => {
  cache.delete(did)
  if (cache.size >= MAX_CACHED_KEYS) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(did, { key, readAt, expiresAt: Date.now() + ttlMs })
}

/**
 * The did:key `did` signs with, or `401 BadJwtIss` when none can be read.
 *
 * A DID hosted here answers from its own row, with no network, whether or not
 * it may use Spaces (a repo that moved out is an outside DID again). Any other
 * is read from the PLC directory (did:plc) or its own host (did:web) and
 * remembered for 10 minutes, a missing key for one. `forceRefresh` reads it
 * again, for a signature the remembered key does not match (the DID may have
 * changed it). While the directory or host fails, the last key read stays good
 * for an hour after it was read, and is asked for again each minute, so nobody
 * can push a good key out with bad signatures during an outage; an answer that
 * names another key, or none, always replaces it. Each read spends one of the
 * lookups of the client behind `req`, and of the hosted account the call is
 * `about` (`PdsSpaceLookupLimitError` once either's are gone).
 */
export const resolvePdsSpaceSigningKey = async (
  database: Database,
  req: Request,
  did: string,
  { about, forceRefresh = false }: { about: string; forceRefresh?: boolean }
): Promise<string> => {
  const unresolved = () =>
    new PdsError(`could not resolve DID: ${did}`, 'BadJwtIss', 401)
  if (did.length > MAX_PDS_SPACE_DID_LENGTH) {
    throw new PdsError('DID is too long', 'BadJwtIss', 401)
  }

  const repo = await database.getPdsRepo({ did })
  if (repo && repo.status !== 'deleted' && !getMovedToHost(repo)) {
    return repo.signingKeyDid
  }
  if (!isResolvableDid(did)) throw unresolved()

  const entry = cache.get(did)
  if (entry && entry.expiresAt > Date.now() && !forceRefresh) {
    if (!entry.key) throw unresolved()
    return entry.key
  }

  const limit = await consumePdsSpaceLookupRateLimit(database, req, about)
  if (!limit.allowed) throw new PdsSpaceLookupLimitError(limit)
  const read = await readRemoteKey(did)
  const now = Date.now()
  if (read === undefined) {
    // Read again: another call may have got an answer since.
    const known = cache.get(did)
    const staleMs = known?.key ? known.readAt + STALE_KEY_MS - now : 0
    if (known?.key && staleMs > 0) {
      if (known.expiresAt <= now) {
        remember(did, known.key, {
          readAt: known.readAt,
          ttlMs: Math.min(MISSING_TTL_MS, staleMs)
        })
      }
      return known.key
    }
  }
  const key = read ?? null
  remember(did, key, {
    readAt: now,
    ttlMs: key ? FOUND_TTL_MS : MISSING_TTL_MS
  })
  if (!key) throw unresolved()
  return key
}
