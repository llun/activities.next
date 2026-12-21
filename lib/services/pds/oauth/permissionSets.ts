import { DidResolverCommon } from '@atproto-labs/did-resolver'
import {
  P256_JWT_ALG,
  SECP256K1_JWT_ALG,
  formatDidKey,
  multibaseToBytes
} from '@atproto/crypto'
import { extractAtprotoData, isAtprotoDid } from '@atproto/did'
import type { LexiconPermissionSet } from '@atproto/oauth-scopes'
import { verifyRecords } from '@atproto/repo'
import { NSID } from '@atproto/syntax'
import { Resolver } from 'node:dns/promises'
import { z } from 'zod'

import { getPlcDirectoryUrl } from '@/lib/config/blueskyPds'
import { blueskyFetch } from '@/lib/services/bluesky/fetch'
import { logger } from '@/lib/utils/logger'
import { safeImageFetch } from '@/lib/utils/safeImageDownload'
import { readResponseArrayBufferWithLimit } from '@/lib/utils/streamLimit'
import { toLoggableError } from '@/lib/utils/toLoggableError'

const LEXICON_COLLECTION = 'com.atproto.lexicon.schema'
const DNS_TIMEOUT_MS = 3_000
const FETCH_TIMEOUT_MS = 5_000
const PROOF_MAX_BYTES = 256 * 1024
const CACHE_TTL_MS = 60 * 60_000
const FAILURE_TTL_MS = 5 * 60_000
const CACHE_MAX = 200

/** A lexicon an OAuth scope names could not be found, fetched or verified. */
export class PdsLexiconError extends Error {
  constructor(
    readonly nsid: string,
    message = `The lexicon ${nsid} could not be loaded`
  ) {
    super(message)
  }
}

/** A permission set could not be found, fetched or verified. */
export class PdsPermissionSetError extends PdsLexiconError {
  constructor(nsid: string) {
    super(nsid, `The permission set ${nsid} could not be loaded`)
  }
}

/** A space type could not be found, fetched or verified. */
export class PdsSpaceTypeError extends PdsLexiconError {
  constructor(nsid: string) {
    super(nsid, `The space type ${nsid} could not be loaded`)
  }
}

const langMap = z.record(z.string(), z.string()).optional()

// Only what the scope code reads: a permission-set definition whose
// permissions are objects naming their resource.
const permissionSetSchema = z.object({
  type: z.literal('permission-set'),
  title: z.string().optional(),
  'title:lang': langMap,
  detail: z.string().optional(),
  'detail:lang': langMap,
  permissions: z
    .array(
      z.looseObject({ type: z.literal('permission'), resource: z.string() })
    )
    .max(100)
})

// A space type's declaration: its title and the collections a bare
// `space:<type>` permission grants.
const spaceSchema = z.object({
  type: z.literal('space'),
  title: z.string().optional(),
  'title:lang': langMap,
  collections: z
    .array(z.string().refine((value) => NSID.isValid(value)))
    .max(100)
})

/** A space type's declaration (`"type": "space"`), as the scope code reads it. */
export type PdsSpaceType = z.infer<typeof spaceSchema>

const lexiconMainSchema = z.discriminatedUnion('type', [
  permissionSetSchema,
  spaceSchema
])
type LexiconMain = z.infer<typeof lexiconMainSchema>

const lexiconRecordSchema = z.looseObject({
  $type: z.literal(LEXICON_COLLECTION),
  id: z.string(),
  defs: z.looseObject({ main: z.unknown() })
})

type CacheEntry =
  { main: LexiconMain; expiresAt: number } | { main: null; expiresAt: number }

const cache = new Map<string, CacheEntry>()

/** Test helper: forget every cached lexicon. */
export const resetPdsPermissionSetCacheForTests = (): void => {
  cache.clear()
}

const remember = (nsid: string, entry: CacheEntry) => {
  if (cache.size >= CACHE_MAX && !cache.has(nsid)) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(nsid, entry)
}

// The DID the authority's `_lexicon` TXT record names: exactly one `did=`.
const resolveAuthorityDid = async (nsid: string): Promise<string> => {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 })
  const records = await resolver.resolveTxt(
    `_lexicon.${NSID.parse(nsid).authority}`
  )
  const dids = records
    .map((chunks) => chunks.join(''))
    .filter((value) => value.startsWith('did='))
    .map((value) => value.slice('did='.length))
  if (dids.length !== 1 || !isAtprotoDid(dids[0])) {
    throw new Error('The authority names no single atproto DID')
  }
  return dids[0]
}

const toDidKey = (key: { type: string; publicKeyMultibase: string }) => {
  if (key.type === 'Multikey') return `did:key:${key.publicKeyMultibase}`
  const bytes = multibaseToBytes(key.publicKeyMultibase)
  return formatDidKey(
    key.type === 'EcdsaSecp256r1VerificationKey2019'
      ? P256_JWT_ALG
      : SECP256K1_JWT_ALG,
    bytes
  )
}

// The record from the authority's repo, checked against the commit its own
// signing key signed, so neither its PDS nor anyone between can change it.
const fetchVerifiedLexicon = async (
  did: string,
  nsid: string
): Promise<unknown> => {
  const resolver = new DidResolverCommon({
    fetch: blueskyFetch,
    plcDirectoryUrl: getPlcDirectoryUrl(),
    allowHttp: false
  })
  // One deadline for the whole lookup, redirects included.
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const document = await resolver.resolve(did as `did:plc:${string}`, {
    signal
  })
  const { key, pds } = extractAtprotoData(document)
  if (!key || !pds) throw new Error('The DID document has no key or PDS')

  const url = new URL('/xrpc/com.atproto.sync.getRecord', pds.serviceEndpoint)
  url.search = new URLSearchParams({
    did,
    collection: LEXICON_COLLECTION,
    rkey: nsid
  }).toString()
  const response = await safeImageFetch(url.toString(), {
    timeoutMs: FETCH_TIMEOUT_MS,
    signal
  })
  if (!response?.ok) throw new Error('The lexicon record was not found')
  const bytes = new Uint8Array(
    await readResponseArrayBufferWithLimit(
      response,
      PROOF_MAX_BYTES,
      'Lexicon record'
    )
  )
  const claims = await verifyRecords(bytes, did, toDidKey(key))
  const claim = claims.find(
    (item) => item.collection === LEXICON_COLLECTION && item.rkey === nsid
  )
  return claim?.record ?? null
}

const loadLexiconMain = async (nsid: string): Promise<LexiconMain> => {
  const did = await resolveAuthorityDid(nsid)
  const record = lexiconRecordSchema.parse(
    await fetchVerifiedLexicon(did, nsid)
  )
  if (record.id !== nsid) throw new Error('The lexicon names another NSID')
  return lexiconMainSchema.parse(record.defs.main)
}

// The `main` definition of the lexicon `nsid` names, as its authority
// publishes it: `_lexicon.<authority>` names the DID, whose repo holds the
// `com.atproto.lexicon.schema` record, verified against the repo's signed
// commit. Every request goes through the outbound guards. Only permission
// sets and space types are read. A definition is kept for an hour, a failure
// for five minutes; a failure answers null.
const resolveLexiconMain = async (
  nsid: string,
  now: number
): Promise<LexiconMain | null> => {
  const cached = cache.get(nsid)
  if (cached && cached.expiresAt > now) return cached.main
  try {
    const main = await loadLexiconMain(nsid)
    remember(nsid, { main, expiresAt: now + CACHE_TTL_MS })
    return main
  } catch (error) {
    logger.warn({
      message: 'Bluesky OAuth lexicon could not be loaded',
      nsid,
      err: toLoggableError(error)
    })
    remember(nsid, { main: null, expiresAt: now + FAILURE_TTL_MS })
    return null
  }
}

/**
 * The permission set an `include:` scope names (see `resolveLexiconMain` for
 * how it is loaded and kept). Throws `PdsPermissionSetError`.
 */
export const resolvePdsPermissionSet = async (
  nsid: string,
  now = Date.now()
): Promise<LexiconPermissionSet> => {
  const main = await resolveLexiconMain(nsid, now)
  if (main?.type !== 'permission-set') throw new PdsPermissionSetError(nsid)
  return main as LexiconPermissionSet
}

/**
 * The space type a `space:` scope names: its declared collections and title
 * (see `resolveLexiconMain` for how it is loaded and kept). Throws
 * `PdsSpaceTypeError`.
 */
export const resolvePdsSpaceType = async (
  nsid: string,
  now = Date.now()
): Promise<PdsSpaceType> => {
  const main = await resolveLexiconMain(nsid, now)
  if (main?.type !== 'space') throw new PdsSpaceTypeError(nsid)
  return main
}
