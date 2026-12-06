import {
  isValidDid,
  isValidHandle,
  isValidNsid,
  isValidRecordKey
} from '@atproto/syntax'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { applyRepoWritesToNativeCopies } from '@/lib/services/bluesky/nativeCopies'

import { withSession } from './accountXrpc'
import {
  assertPdsPermission,
  getPdsBearerToken,
  pdsAuthErrorResponse,
  requirePdsAccessAuth
} from './bearerAuth'
import { uploadPdsBlob } from './blobs'
import {
  MAX_PDS_BLOB_SIZE_BYTES,
  MAX_PDS_NSID_LENGTH,
  MAX_PDS_UPLOAD_BYTES_IN_FLIGHT,
  MAX_PDS_WRITES_PER_COMMIT
} from './constants'
import type { PdsXrpcHandler, PdsXrpcHandlerContext } from './dispatch'
import {
  PdsAccountNotFoundError,
  PdsAuthenticationRequiredError,
  PdsError,
  PdsMoveOutPendingError
} from './errors'
import { type PdsValidationStatus, validatePdsRecord } from './lexicons'
import { readMoveOutSession } from './moveSession'
import { getMovedToHost } from './moved'
import type { PdsWriteInput } from './prepare'
import { requireActiveHostedPrincipal } from './principal'
import {
  PDS_WRITE_POINTS,
  consumePdsBlobUploadRateLimit,
  consumePdsServiceAuthClientLimit,
  consumePdsServiceAuthJti,
  consumePdsServiceAuthUploadAttempt,
  consumePdsWriteRateLimit,
  isPdsServiceAuthJtiUsed
} from './rateLimit'
import {
  applyPdsWrites,
  createPdsRecord,
  deletePdsRecord,
  putPdsRecord
} from './repo'
import {
  INVALID_SERVICE_TOKEN,
  type ParsedServiceAuthToken,
  type ServiceAuthClaims,
  isServiceAuthToken,
  parseServiceAuthToken,
  verifyServiceAuthSignature
} from './serviceAuth'
import {
  PDS_PROXY_MAX_REQUEST_BYTES,
  readPdsRequestBody,
  xrpcInternalErrorResponse
} from './serviceProxy'
import {
  type XrpcRateLimitStatus,
  pickTighterXrpcRateLimit,
  withXrpcRateLimitHeaders,
  xrpcErrorFromThrown,
  xrpcErrorResponse,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from './xrpc'

// Repo writes and blob uploads from a signed-in Bluesky app: the same repo
// services the website's own writes use, behind the session, the account's
// own repo only, lexicon validation and per-account write limits.

const UPLOAD_BLOB_NSID = 'com.atproto.repo.uploadBlob'
// getServiceAuth issues an uploadBlob token to this PDS for up to an hour.
const UPLOAD_SERVICE_AUTH_MAX_SECONDS = 60 * 60

const Nsid = z
  .string()
  .max(MAX_PDS_NSID_LENGTH)
  .refine(isValidNsid, 'Invalid collection NSID')
const RecordKey = z.string().refine(isValidRecordKey, 'Invalid record key')
const Cid = z.string().optional()
// Only putRecord's swapRecord may be null ("the record must not exist").
const CidOrNull = z.string().nullable().optional()
const RecordValue = z.record(z.string(), z.unknown())

const CreateRecordBody = z.object({
  repo: z.string(),
  collection: Nsid,
  rkey: RecordKey.optional(),
  validate: z.boolean().optional(),
  record: RecordValue,
  swapCommit: Cid
})
const PutRecordBody = z.object({
  repo: z.string(),
  collection: Nsid,
  rkey: RecordKey,
  validate: z.boolean().optional(),
  record: RecordValue,
  swapRecord: CidOrNull,
  swapCommit: Cid
})
const DeleteRecordBody = z.object({
  repo: z.string(),
  collection: Nsid,
  rkey: RecordKey,
  swapRecord: Cid,
  swapCommit: Cid
})
const ApplyWritesBody = z.object({
  repo: z.string(),
  validate: z.boolean().optional(),
  swapCommit: Cid,
  writes: z
    .array(
      z.discriminatedUnion('$type', [
        z.object({
          $type: z.literal('com.atproto.repo.applyWrites#create'),
          collection: Nsid,
          rkey: RecordKey.optional(),
          value: RecordValue
        }),
        z.object({
          $type: z.literal('com.atproto.repo.applyWrites#update'),
          collection: Nsid,
          rkey: RecordKey,
          value: RecordValue
        }),
        z.object({
          $type: z.literal('com.atproto.repo.applyWrites#delete'),
          collection: Nsid,
          rkey: RecordKey
        })
      ])
    )
    .min(1)
    .max(MAX_PDS_WRITES_PER_COMMIT)
})

const invalidRequest = (message: string) =>
  xrpcErrorResponse({ error: 'InvalidRequest', message, status: 400 })

// The body as `schema` reads it, or the response that refuses it: over 2 MiB
// is 413 before anything is parsed.
const readBody = async <T>(
  req: Request,
  schema: z.ZodType<T>
): Promise<T | Response> => {
  const bytes = await readPdsRequestBody(req)
  if (!bytes) {
    return xrpcErrorResponse({
      error: 'PayloadTooLarge',
      message: `Request body is larger than ${PDS_PROXY_MAX_REQUEST_BYTES} bytes`,
      status: 413
    })
  }
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return invalidRequest('Send a JSON body')
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.join('/')
    return invalidRequest(
      path ? `${path}: ${issue.message}` : (issue?.message ?? 'Invalid body')
    )
  }
  return parsed.data
}

// `repo` is the session's DID or a handle this server resolves to it; a write
// never reaches another repo.
const requireOwnRepo = async (
  database: Database,
  repo: string,
  did: string,
  domain: string
) => {
  if (repo === did) return
  const handle = repo.toLowerCase()
  const isDid = isValidDid(repo)
  if (!isDid && !isValidHandle(handle)) {
    throw new PdsError('Invalid repo identifier', 'InvalidRequest')
  }
  const row = isDid
    ? await database.getPdsRepo({ did: repo })
    : await database.getPdsRepoByHandle({ handle, domain })
  if (!row || row.domain !== domain || row.status === 'deleted') {
    throw new PdsError('Account not found', 'AccountNotFound', 403)
  }
  if (row.did !== did) throw new PdsAuthenticationRequiredError()
}

// A move snapshots the repo, so no write may land while one is under way or
// after the account switched away.
const refuseWhileMoving = async (database: Database, did: string) => {
  const repo = await database.getPdsRepo({ did })
  const movedTo = repo ? getMovedToHost(repo) : null
  if (movedTo) {
    throw new PdsError(
      `This Bluesky account has moved to ${movedTo}.`,
      'AccountMoved',
      409
    )
  }
  if (await readMoveOutSession(database, did)) {
    throw new PdsMoveOutPendingError()
  }
}

type RepoWrite = { action: 'create' | 'update' | 'delete'; collection: string }

// One write method: the live session and one call of the account's budget
// (before the body is read), the body, an OAuth session's repo: permission
// for every write in it, the account's own repo, no move under way and the
// write points, then `run`.
const writeHandler =
  <T extends { repo: string }>(
    schema: z.ZodType<T>,
    points: (body: T) => number,
    repoWrites: (body: T) => RepoWrite[],
    run: (database: Database, did: string, body: T) => Promise<Response>
  ): PdsXrpcHandler =>
  (context) =>
    withSession(
      context,
      async (database, session) => {
        const { did } = session
        const body = await readBody(context.req, schema)
        if (body instanceof Response) return body
        assertPdsPermission(session, (permissions) => {
          for (const write of repoWrites(body)) permissions.assertRepo(write)
        })
        await requireOwnRepo(database, body.repo, did, context.pdsDomain.domain)
        await refuseWhileMoving(database, did)
        const limit = await consumePdsWriteRateLimit(
          database,
          did,
          points(body)
        )
        if (!limit.allowed) {
          return xrpcRateLimitExceededResponse(
            limit.retryAfterSeconds,
            false,
            limit
          )
        }
        const response = await run(database, did, body).catch(
          (error: unknown) => xrpcErrorFromThrown(error, context.isHead)
        )
        return withXrpcRateLimitHeaders(response, limit)
      },
      // Each write's collection is in the body: checked above.
      { authorize: 'in-handler', rateLimited: true }
    )

/** `com.atproto.repo.createRecord`. */
export const handleCreateRecord = writeHandler(
  CreateRecordBody,
  () => PDS_WRITE_POINTS.create,
  ({ collection }) => [{ action: 'create', collection }],
  async (database, did, body) => {
    const validationStatus = validatePdsRecord(body)
    const { uri, cid, commit } = await createPdsRecord(database, {
      did,
      collection: body.collection,
      rkey: body.rkey,
      record: body.record,
      swapCommit: body.swapCommit,
      validate: body.validate
    })
    if (commit) {
      await applyRepoWritesToNativeCopies(database, did, [uri])
    }
    return xrpcJsonResponse({
      uri,
      cid,
      ...(commit ? { commit } : {}),
      validationStatus
    })
  }
)

/** `com.atproto.repo.putRecord`: no commit when the record is unchanged. */
export const handlePutRecord = writeHandler(
  PutRecordBody,
  () => PDS_WRITE_POINTS.update,
  // A put may create the record, so it needs both, as on the reference PDS.
  ({ collection }) => [
    { action: 'create', collection },
    { action: 'update', collection }
  ],
  async (database, did, body) => {
    const validationStatus = validatePdsRecord(body)
    const { uri, cid, commit } = await putPdsRecord(database, {
      did,
      collection: body.collection,
      rkey: body.rkey,
      record: body.record,
      swapCommit: body.swapCommit,
      swapRecord: body.swapRecord
    })
    if (commit) {
      await applyRepoWritesToNativeCopies(database, did, [uri])
    }
    return xrpcJsonResponse({
      uri,
      cid,
      ...(commit ? { commit } : {}),
      validationStatus
    })
  }
)

/**
 * `com.atproto.repo.deleteRecord`: a record that is not there answers 200 with
 * no commit, unless a swap says otherwise.
 */
export const handleDeleteRecord = writeHandler(
  DeleteRecordBody,
  () => PDS_WRITE_POINTS.delete,
  ({ collection }) => [{ action: 'delete', collection }],
  async (database, did, body) => {
    const { commit } = await deletePdsRecord(database, {
      did,
      collection: body.collection,
      rkey: body.rkey,
      swapCommit: body.swapCommit,
      swapRecord: body.swapRecord
    })
    if (commit) {
      await applyRepoWritesToNativeCopies(database, did, [
        `at://${did}/${body.collection}/${body.rkey}`
      ])
    }
    return xrpcJsonResponse(commit ? { commit } : {})
  }
)

const WRITE_ACTION = {
  'com.atproto.repo.applyWrites#create': 'create',
  'com.atproto.repo.applyWrites#update': 'update',
  'com.atproto.repo.applyWrites#delete': 'delete'
} as const

/** `com.atproto.repo.applyWrites`: every write in one commit. */
export const handleApplyWrites = writeHandler(
  ApplyWritesBody,
  (body) =>
    body.writes.reduce(
      (sum, write) => sum + PDS_WRITE_POINTS[WRITE_ACTION[write.$type]],
      0
    ),
  (body) =>
    body.writes.map((write) => ({
      action: WRITE_ACTION[write.$type],
      collection: write.collection
    })),
  async (database, did, body) => {
    const statuses: (PdsValidationStatus | undefined)[] = []
    const writes: PdsWriteInput[] = body.writes.map((write) => {
      if (write.$type === 'com.atproto.repo.applyWrites#delete') {
        statuses.push(undefined)
        return {
          action: 'delete',
          collection: write.collection,
          rkey: write.rkey
        }
      }
      statuses.push(
        validatePdsRecord({
          ...write,
          record: write.value,
          validate: body.validate
        })
      )
      return write.$type === 'com.atproto.repo.applyWrites#update'
        ? {
            action: 'update',
            collection: write.collection,
            rkey: write.rkey,
            record: write.value
          }
        : {
            action: 'create',
            collection: write.collection,
            rkey: write.rkey,
            record: write.value
          }
    })
    const { commit, results } = await applyPdsWrites(database, {
      did,
      writes,
      swapCommit: body.swapCommit,
      validate: body.validate
    })
    if (commit) {
      await applyRepoWritesToNativeCopies(
        database,
        did,
        results.map((result, index) =>
          result.action === 'delete'
            ? `at://${did}/${writes[index].collection}/${writes[index].rkey}`
            : result.uri
        )
      )
    }
    return xrpcJsonResponse({
      ...(commit ? { commit } : {}),
      results: results.map((result, index) =>
        result.action === 'delete'
          ? { $type: 'com.atproto.repo.applyWrites#deleteResult' }
          : {
              $type: `com.atproto.repo.applyWrites#${result.action}Result`,
              uri: result.uri,
              cid: result.cid,
              validationStatus: statuses[index]
            }
      )
    })
  }
)

const invalidServiceToken = (message: string) =>
  new PdsError(message, 'InvalidToken', 401)

// The claims of a service-auth upload: a token the account signed for this
// PDS's uploadBlob (the video service uploads with one). The caller has run
// the free checks (`parseServiceAuthToken`) and spent the client limiter; this
// checks the signature against the repo's stored public key (never a DID
// document, never the private key), then the account's live state. The jti
// is spent later, after the blob is stored.
const authenticateServiceUpload = async (
  database: Database,
  parsed: ParsedServiceAuthToken,
  { pdsDomain }: PdsXrpcHandlerContext
): Promise<ServiceAuthClaims> => {
  const { iss } = parsed.claims
  const repo = await database.getPdsRepo({ did: iss })
  if (!repo || repo.domain !== pdsDomain.domain || repo.status === 'deleted') {
    throw invalidServiceToken(INVALID_SERVICE_TOKEN)
  }
  await verifyServiceAuthSignature(parsed, repo.signingKeyDid)
  try {
    await requireActiveHostedPrincipal(database, {
      did: iss,
      domain: pdsDomain.domain
    })
  } catch (error) {
    if (error instanceof PdsAccountNotFoundError) {
      throw invalidServiceToken(INVALID_SERVICE_TOKEN)
    }
    throw error
  }
  return parsed.claims
}

// Bytes of uploads under way per account, by declared Content-Length (a
// missing one counts as the largest blob), so a post's images and captions
// can upload together while one account cannot hold unbounded memory.
// shortcut: counted per process, so with several instances (Cloud Run) an
// account may hold this much on each; move it to the database if that matters.
const uploadBytesInFlight = new Map<string, number>()

/** How many accounts hold in-flight upload bytes, for tests. */
export const countPdsUploadsInFlightForTests = () => uploadBytesInFlight.size

const blobTooLarge = () =>
  xrpcErrorResponse({
    error: 'BlobTooLarge',
    message: `Blob is larger than ${MAX_PDS_BLOB_SIZE_BYTES} bytes`,
    status: 413
  })

/** `com.atproto.repo.uploadBlob`: stores the body, at most 50 MiB, as is. */
export const handleUploadBlob: PdsXrpcHandler = async (context) => {
  const { req, isHead } = context
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  let did: string
  let serviceClaims: ServiceAuthClaims | null = null
  let rateLimit: XrpcRateLimitStatus | undefined
  const respond = (response: Response) =>
    withXrpcRateLimitHeaders(response, rateLimit)
  try {
    const token = getPdsBearerToken(req)
    if (token && isServiceAuthToken(token)) {
      const parsed = parseServiceAuthToken(token, {
        aud: context.pdsDomain.did,
        lxm: UPLOAD_BLOB_NSID,
        maxLifetimeSeconds: UPLOAD_SERVICE_AUTH_MAX_SECONDS
      })
      // A well-formed token costs a signature check: limit them per client.
      const limit = await consumePdsServiceAuthClientLimit(
        database,
        req,
        context.pdsDomain.domain
      )
      if (!limit.allowed) {
        return xrpcRateLimitExceededResponse(
          limit.retryAfterSeconds,
          isHead,
          limit
        )
      }
      rateLimit = pickTighterXrpcRateLimit(rateLimit, limit)
      serviceClaims = await authenticateServiceUpload(database, parsed, context)
      did = serviceClaims.iss
    } else {
      did = (
        await requirePdsAccessAuth(database, req, {
          domain: context.pdsDomain.domain,
          // An OAuth session's blob: permission, for the type it uploads. With
          // no type the upload is refused below as a bad request instead.
          authorize: (permissions) => {
            const mime = (req.headers.get('content-type') ?? '')
              .split(';')[0]
              .trim()
              .toLowerCase()
            if (mime) permissions.assertBlob({ mime })
          }
        })
      ).did
    }
  } catch (error) {
    return respond(pdsAuthErrorResponse(error, isHead))
  }
  let reserved = 0
  try {
    // A replayed token is refused before it reserves or spends anything; the
    // atomic spend below still decides between two racing uses.
    if (
      serviceClaims &&
      (await isPdsServiceAuthJtiUsed(database, serviceClaims))
    ) {
      throw invalidServiceToken('Service token was already used')
    }
    // A failed upload leaves the token usable, but only for a few tries,
    // spent before it reserves bytes or the account's upload limits.
    if (
      serviceClaims &&
      !(await consumePdsServiceAuthUploadAttempt(database, serviceClaims))
    ) {
      throw invalidServiceToken('Service token was tried too many times')
    }
    const mimeType = req.headers.get('content-type')
    if (!mimeType) return respond(invalidRequest('Content-Type is required'))
    await refuseWhileMoving(database, did)
    // An empty or invalid Content-Length counts as missing: the largest blob.
    const lengthHeader = req.headers.get('content-length')?.trim() ?? ''
    const declared = Number(lengthHeader)
    const declaredBytes =
      lengthHeader !== '' && Number.isSafeInteger(declared) && declared >= 0
        ? declared
        : MAX_PDS_BLOB_SIZE_BYTES
    if (declaredBytes > MAX_PDS_BLOB_SIZE_BYTES) return respond(blobTooLarge())
    // Before the hourly and daily limits, so a refused attempt costs nothing.
    const inFlight = uploadBytesInFlight.get(did) ?? 0
    if (inFlight + declaredBytes > MAX_PDS_UPLOAD_BYTES_IN_FLIGHT) {
      return respond(xrpcRateLimitExceededResponse(1))
    }
    if (declaredBytes > 0) {
      uploadBytesInFlight.set(did, inFlight + declaredBytes)
      reserved = declaredBytes
    }
    const limit = await consumePdsBlobUploadRateLimit(database, did)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        false,
        limit
      )
    }
    rateLimit = pickTighterXrpcRateLimit(rateLimit, limit)
    // At most what the request declared: a longer body is refused.
    const bytes = await readPdsRequestBody(req, declaredBytes)
    if (!bytes) return respond(blobTooLarge())
    const blob = await uploadPdsBlob(database, { did, bytes, mimeType })
    // Spent only after the blob is stored, so a dropped connection or a
    // storage failure leaves the token usable for the video service's retry.
    // Two racing uploads with one token: the loser's staged blob is unused and
    // the retention sweep removes it.
    if (
      serviceClaims &&
      !(await consumePdsServiceAuthJti(database, serviceClaims))
    ) {
      throw invalidServiceToken('Service token was already used')
    }
    return respond(
      xrpcJsonResponse({
        blob: {
          $type: 'blob',
          ref: { $link: blob.cid },
          mimeType: blob.mimeType,
          size: blob.size
        }
      })
    )
  } catch (error) {
    return respond(xrpcErrorFromThrown(error, isHead))
  } finally {
    if (reserved > 0) {
      const left = (uploadBytesInFlight.get(did) ?? 0) - reserved
      if (left > 0) uploadBytesInFlight.set(did, left)
      else uploadBytesInFlight.delete(did)
    }
  }
}
