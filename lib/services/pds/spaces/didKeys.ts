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
  type PdsSpaceLookupHost,
  checkPdsSpaceLookupRateLimit,
  consumePdsSpaceLookupRateLimit
} from '@/lib/services/pds/rateLimit'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { PdsRememberedKeys } from './rememberedKeys'

// The `#atproto` signing key of any DID, to check what a space's authority
// or a member signed (a space credential, a delegation token, a service-auth
// token). Every lookup goes through `safeRemoteFetch` (https, public addresses,
// no redirects, a body cap and a deadline) and is counted against the calling
// client and the account the call is about.

const WEB_PREFIX = 'did:web:'
const KEY_TYPES = new Set([
  'Multikey',
  'EcdsaSecp256r1VerificationKey2019',
  'EcdsaSecp256k1VerificationKey2019'
])

const remembered = new PdsRememberedKeys<string>({
  max: 10_000,
  refreshEveryMs: 0
})

/** Test helper: forget every remembered key. */
export const resetPdsDidKeyCacheForTests = (): void => {
  remembered.clear()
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
    key = await (did.startsWith(WEB_PREFIX) ? readWebKey(did) : readPlcKey(did))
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

/**
 * The did:key `did` signs with, or `401 BadJwtIss` when none can be read.
 *
 * A DID hosted here answers from its own row, with no network, whether or not
 * it may use Spaces (a repo that moved out is an outside DID again). Any other
 * is read from the PLC directory (did:plc) or its own host (did:web) and
 * remembered for 10 minutes, a missing key for one. `forceRefresh` reads it
 * again, for a signature the remembered key does not match (the DID may have
 * changed it). While the directory or host fails, or no lookup is left, the
 * last key read stays good for an hour after it was read
 * (`PdsRememberedKeys`), so nobody can push a good key out with bad signatures.
 * Each read spends one of the lookups of the client behind `req`, of the hosted
 * account the call is `about` and of the did:web host asked
 * (`PdsSpaceLookupLimitError` once any of them has none).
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

  const at: PdsSpaceLookupHost = did.startsWith(WEB_PREFIX)
    ? { host: did.slice(WEB_PREFIX.length) }
    : 'plcDirectory'
  const key = await remembered.resolve(did, {
    forceRefresh,
    spend: () => consumePdsSpaceLookupRateLimit(database, req, about, at),
    check: () => checkPdsSpaceLookupRateLimit(database, req, about, [at]),
    read: () => readRemoteKey(did)
  })
  if (!key) throw unresolved()
  return key
}
