import { TID } from '@atproto/common'
import { parseCid, parseCidSafe } from '@atproto/lex-data'
import { lexToJson } from '@atproto/lex-json'
import {
  SpacePermission,
  type SpacePermissionMatchOperation
} from '@atproto/oauth-scopes'
import { cborToLexRecord } from '@atproto/repo'
import {
  COMMIT_MAC_PROFILE,
  type CreateMacParams,
  LtHash,
  type MacProfile,
  RECORD_MAC_PROFILE,
  SPACE_CREDENTIAL_MAX_AGE_SEC,
  type SerializedRecord,
  type SpaceCommit,
  isP256DidKey,
  spaceHostAud,
  writeRepoStar
} from '@atproto/space'
import {
  type NsidString,
  type RecordKeyString,
  SpaceRef,
  isValidDid,
  isValidNsid,
  isValidRecordKey,
  isValidTid,
  isValidUri
} from '@atproto/syntax'
import { z } from 'zod'

import {
  type BlueskyPdsDomainConfig,
  isPdsSpacesAllowedDid
} from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { PdsSpace } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import type { PdsAccessPrincipal } from '@/lib/services/pds/bearerAuth'
import { resolvePdsBlobObjectStore } from '@/lib/services/pds/blobStorage'
import {
  MAX_PDS_NSID_LENGTH,
  MAX_PDS_SPACE_DID_LENGTH,
  MAX_PDS_SPACE_WRITERS,
  MAX_PDS_WRITES_PER_COMMIT
} from '@/lib/services/pds/constants'
import type {
  PdsXrpcHandler,
  PdsXrpcHandlerContext
} from '@/lib/services/pds/dispatch'
import { PdsError } from '@/lib/services/pds/errors'
import { isHostedPdsRepo } from '@/lib/services/pds/moved'
import {
  PDS_WRITE_POINTS,
  type PdsRateLimitResult,
  consumePdsServiceAuthClientLimit,
  consumePdsSpaceMemberRemovalRateLimit,
  consumePdsSpaceNotifyRateLimit,
  consumePdsSpaceRevocationRateLimit,
  consumePdsSpaceStrangerUpdateRateLimit,
  consumePdsSpaceSyncClientLimit,
  consumePdsSpaceTokenRateLimit,
  consumePdsSpaceUnheldRevocationRateLimit,
  consumePdsSpaceWriteRateLimit
} from '@/lib/services/pds/rateLimit'
import { xrpcInternalErrorResponse } from '@/lib/services/pds/serviceProxy'
import { readBody } from '@/lib/services/pds/writeXrpc'
import {
  withXrpcRateLimitHeaders,
  xrpcBlobResponse,
  xrpcCarResponse,
  xrpcEmptyResponse,
  xrpcErrorFromThrown,
  xrpcErrorResponse,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from '@/lib/services/pds/xrpc'

import {
  type PdsSpaceAccess,
  assertPdsSpacePermission,
  withSpaceSession
} from './auth'
import {
  isPdsSpaceCredentialRequest,
  requirePdsSpaceCredential,
  requirePdsSpaceRepoCredential,
  withPdsSpaceCredential
} from './credentialAuth'
import {
  authorizePdsSpaceSync,
  createPdsSpaceDelegationToken,
  removePdsSpaceWriterForAccount,
  requirePdsSpaceHost
} from './hosting'
import {
  getPdsSpaceMacRequest,
  varyOnPdsSpaceMac,
  withPdsSpaceMac
} from './mac'
import { findPdsSpaceAuthority } from './notify'
import { assertNotPdsSpacePolicyRecord, mayWritePdsSpace } from './policy'
import { PdsSpaceNotFoundError, toSpaceRef } from './ref'
import { PdsSpaceLookupLimitError } from './rememberedKeys'
import {
  type PdsSpaceWriteAction,
  type PdsSpaceWriteInput,
  type PdsSpaceWriteResult,
  applySpaceWrites,
  buildPdsSpaceCommit,
  clearSpaceRecords,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount,
  doMembersOnlyLoseAccess,
  nextPdsSpaceRev,
  putPdsSpaceMembersForAccount,
  removePdsSpaceMembersForAccount,
  requirePdsMemberspace,
  requirePdsSpace,
  updatePdsSpaceForAccount
} from './repo'
import {
  type PdsInboundServiceClaims,
  requirePdsInboundServiceAuth
} from './serviceAuth'
import { queuePdsSpaceUpdate } from './syncers'

// The atproto Spaces methods (`com.atproto.space.*`, and the member list's
// `com.atproto.memberspace.*`): the account's own spaces and its own records in
// any space for its session, the seven repo reads also for a space credential,
// the space host's side (issuing those credentials, the space's writers), and
// the notices other servers send (a write to a space hosted here, a revoked
// credential), with the shapes, checks and error names of the reference PDS's
// handlers. Every answer is private to its caller.

const STAR_CONTENT_TYPE = 'application/vnd.dasl.star'
const STAR_PAGE_SIZE = 500

const Space = z.string()
const Did = z.string().refine(isValidDid, 'Invalid DID')
const Nsid = z
  .string()
  .max(MAX_PDS_NSID_LENGTH)
  .refine(isValidNsid, 'Invalid NSID')
const RecordKey = z.string().refine(isValidRecordKey, 'Invalid record key')
const RecordValue = z.record(z.string(), z.unknown())
const Limit = (max: number, fallback: number) =>
  z.coerce.number().int().min(1).max(max).default(fallback)
const Flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

// Every answer of a Spaces method, a refusal included, is for its caller only.
const privateAnswer = (response: Response): Response => {
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

// One Spaces method for a session: the session (`withSpaceSession`), then
// `run`.
const spaceMethod =
  (
    access: PdsSpaceAccess,
    run: (
      database: Database,
      session: PdsAccessPrincipal,
      context: PdsXrpcHandlerContext
    ) => Promise<Response>
  ): PdsXrpcHandler =>
  async (context) =>
    privateAnswer(
      await withSpaceSession(context, access, (database, session) =>
        run(database, session, context)
      )
    )

// A cursor parameter; an empty one is no cursor, as the reference reads it.
const Cursor = z
  .string()
  .optional()
  .transform((value) => value || undefined)

// The reference PDS's cap on a JSON body, for the methods anyone may call.
const MAX_JSON_BYTES = 150 * 1024

const invalidRequest = (message: string) =>
  xrpcErrorResponse({ error: 'InvalidRequest', message, status: 400 })

// The query parameters as `schema` reads them, or the answer refusing them.
const readParams = <T>(
  context: PdsXrpcHandlerContext,
  schema: z.ZodType<T>
): T | Response => {
  const params = Object.fromEntries(context.req.nextUrl.searchParams)
  const parsed = schema.safeParse(params)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const path = issue?.path.join('/')
  return invalidRequest(
    path ? `${path}: ${issue.message}` : (issue?.message ?? 'Invalid query')
  )
}

// A record operation's collection is an NSID the body schema checked.
const assertSpace = (
  session: PdsAccessPrincipal,
  ref: SpaceRef,
  operation:
    | SpacePermissionMatchOperation
    | { action: PdsSpaceWriteAction['action']; collection: string }
) =>
  assertPdsSpacePermission(
    session,
    ref,
    operation as SpacePermissionMatchOperation
  )

// A write names the session's own repo, or is `403 Forbidden`.
const assertOwnRepo = (session: PdsAccessPrincipal, repo: string) => {
  if (repo !== session.did) {
    throw new PdsError('repo must match authenticated user', 'Forbidden', 403)
  }
}

// Management is the authority's alone (`NotAuthorized`), checked before the
// permission so another authority's space reads as the reference PDS answers.
const assertAuthority = (
  session: PdsAccessPrincipal,
  ref: SpaceRef,
  operation: SpacePermissionMatchOperation
) => {
  if (ref.spaceDid !== session.did) {
    throw new PdsError('Not the space authority', 'NotAuthorized')
  }
  assertSpace(session, ref, operation)
}

const tooMany = (limit: PdsRateLimitResult) =>
  xrpcRateLimitExceededResponse(limit.retryAfterSeconds, false, limit)

// Spends a write's points of the account's Spaces budget, or `spend`'s, then
// runs it.
const withWriteLimit = async (
  database: Database,
  did: string,
  points: number,
  run: () => Promise<Response>,
  spend = consumePdsSpaceWriteRateLimit
): Promise<Response> => {
  const limit = await spend(database, did, points)
  if (!limit.allowed) return tooMany(limit)
  return withXrpcRateLimitHeaders(await run(), limit)
}

const authorizeWrites =
  (session: PdsAccessPrincipal, ref: SpaceRef) =>
  (actions: PdsSpaceWriteAction[]) => {
    for (const { action, collection } of actions) {
      assertSpace(session, ref, { action, collection })
    }
  }

// Checked before the space is looked up or the budget spent, so a session
// without the grant learns nothing about the space: `putRecord` needs create
// or update on its collection (the engine then asks for the one it does).
const assertCreateOrUpdate = (
  session: PdsAccessPrincipal,
  ref: SpaceRef,
  collection: string
) => {
  const action = session.permissions?.allowsSpace(ref, {
    action: 'create',
    collection: collection as NsidString
  })
    ? 'create'
    : 'update'
  assertSpace(session, ref, { action, collection })
}

// A batch with no per-write check to run first needs some write grant in the
// space before anything is looked up (`clearRecords` a delete, an empty
// `applyWrites` any write), so a session without one gets the same refusal
// whether or not the space exists.
const assertSomeWrite = (
  session: PdsAccessPrincipal,
  ref: SpaceRef,
  actions: readonly ('create' | 'update' | 'delete')[]
) => {
  const granted = [...(session.permissions?.scopes ?? [])].flatMap(
    (scope) => SpacePermission.fromString(scope)?.collection ?? []
  )
  for (const action of actions) {
    const collection = granted.find((candidate) =>
      session.permissions?.allowsSpace(ref, { action, collection: candidate })
    )
    if (collection) return assertSpace(session, ref, { action, collection })
  }
  assertSpace(session, ref, { action: actions[0], collection: '*' })
}

const recordResult = (result: PdsSpaceWriteResult) =>
  result.action === 'delete'
    ? {}
    : {
        uri: result.uri,
        cid: result.cid,
        validationStatus: result.validationStatus
      }

const toJson = (value: unknown) => lexToJson(value as never)

const recordValue = (bytes: Uint8Array) => toJson(cborToLexRecord(bytes))

// --- Management ---------------------------------------------------------

const CreateSpaceBody = z.object({
  spaceType: Nsid,
  skey: RecordKey.optional(),
  policy: z.unknown()
})

/** `com.atproto.space.createSpace`. */
export const handleCreateSpace = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, CreateSpaceBody)
    if (body instanceof Response) return body
    const ref = new SpaceRef(
      session.did as never,
      body.spaceType as NsidString,
      (body.skey ?? TID.nextStr()) as RecordKeyString
    )
    assertSpace(session, ref, { manage: 'create' })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.create,
      async () => {
        await createPdsSpaceForAccount(database, {
          did: session.did,
          ref,
          policy: body.policy
        })
        return xrpcJsonResponse({ space: ref.toString() })
      }
    )
  }
)

const UpdateSpaceBody = z.object({ space: Space, policy: z.unknown() })

/** `com.atproto.space.updateSpace`. */
export const handleUpdateSpace = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, UpdateSpaceBody)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'update' })
    const limit = await updatePdsSpaceForAccount(database, {
      did: session.did,
      ref,
      policy: body.policy
    })
    return limit.allowed
      ? withXrpcRateLimitHeaders(xrpcEmptyResponse(), limit)
      : tooMany(limit)
  }
)

/** `com.atproto.space.deleteSpace`. */
export const handleDeleteSpace = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, z.object({ space: Space }))
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'delete' })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.delete,
      async () => {
        await deletePdsSpaceForAccount(database, { did: session.did, ref })
        return xrpcEmptyResponse()
      }
    )
  }
)

/** `com.atproto.space.getSpace`. */
export const handleGetSpace = spaceMethod(
  'read',
  async (database, session, context) => {
    const params = readParams(context, z.object({ space: Space }))
    if (params instanceof Response) return params
    const ref = toSpaceRef(params.space)
    assertAuthority(session, ref, { action: 'read_self' })
    const space = await requirePdsSpace(database, session.did, ref)
    return xrpcJsonResponse(
      { space: space.uri, policy: JSON.parse(space.policy ?? 'null') },
      { isHead: context.isHead }
    )
  }
)

const ListSpacesParams = z.object({
  spaceDid: Did.optional(),
  spaceType: Nsid.optional(),
  limit: Limit(100, 50),
  cursor: Cursor
})

/**
 * `com.atproto.space.listSpaces`: the account's live spaces. The filters are
 * the permission's target, so an unfiltered listing needs a wildcard grant.
 */
export const handleListSpaces = spaceMethod(
  'read',
  async (database, session, context) => {
    const params = readParams(context, ListSpacesParams)
    if (params instanceof Response) return params
    assertPdsSpacePermission(
      session,
      {
        spaceType: params.spaceType ?? '*',
        authority: params.spaceDid ?? '*',
        skey: '*'
      } as never,
      { action: 'read_self' }
    )
    if (params.cursor !== undefined) {
      try {
        SpaceRef.parse(params.cursor)
      } catch {
        throw new PdsError('Malformed cursor', 'InvalidCursor')
      }
    }
    const { spaces, cursor } = await database.listPdsSpaces({
      did: session.did,
      spaceType: params.spaceType,
      authorityDid: params.spaceDid,
      cursor: params.cursor,
      limit: params.limit
    })
    return xrpcJsonResponse(
      {
        cursor,
        spaces: spaces.map((space) => ({
          space: space.uri,
          spaceRev: space.spaceRev ?? undefined,
          repoRev: space.rev ?? undefined,
          data: space.setHash
            ? toJson(new LtHash(space.setHash).digest())
            : undefined
        }))
      },
      { isHead: context.isHead }
    )
  }
)

// --- Members ------------------------------------------------------------

const MemberDid = Did.max(MAX_PDS_SPACE_DID_LENGTH)
const MAX_MEMBERS_PER_CALL = 100

const PutMembersBody = z.object({
  space: Space,
  members: z
    .array(z.object({ did: MemberDid, read: z.boolean(), write: z.boolean() }))
    .max(MAX_MEMBERS_PER_CALL)
})

/**
 * `com.atproto.memberspace.putMembers`. One that only takes access away is paid
 * for as a removal, so spent write points never keep anyone in.
 */
export const handlePutSpaceMembers = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, PutMembersBody)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'update' })
    const put = {
      did: session.did,
      ref,
      members: body.members.map(({ did, read, write }) => ({
        memberDid: did,
        canRead: read,
        canWrite: write
      }))
    }
    const run = async () => {
      await putPdsSpaceMembersForAccount(database, put)
      return xrpcEmptyResponse()
    }
    const { length } = body.members
    return (await doMembersOnlyLoseAccess(database, put))
      ? withWriteLimit(
          database,
          session.did,
          length,
          run,
          consumePdsSpaceMemberRemovalRateLimit
        )
      : withWriteLimit(
          database,
          session.did,
          PDS_WRITE_POINTS.update * length,
          run
        )
  }
)

const RemoveMembersBody = z.object({
  space: Space,
  dids: z.array(Did).max(MAX_MEMBERS_PER_CALL)
})

/**
 * `com.atproto.memberspace.removeMembers`: from a budget of its own, so it is
 * still possible once the account's write points are spent.
 */
export const handleRemoveSpaceMembers = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, RemoveMembersBody)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'update' })
    return withWriteLimit(
      database,
      session.did,
      body.dids.length,
      async () => {
        await removePdsSpaceMembersForAccount(database, {
          did: session.did,
          ref,
          dids: body.dids
        })
        return xrpcEmptyResponse()
      },
      consumePdsSpaceMemberRemovalRateLimit
    )
  }
)

/**
 * `com.atproto.memberspace.listMembers`: for the authority's session alone. The
 * cursor is the last member's DID, the last page's too.
 */
export const handleListSpaceMembers = spaceMethod(
  'read',
  async (database, session, context) => {
    const params = readParams(
      context,
      z.object({ space: Space, limit: Limit(1000, 100), cursor: Cursor })
    )
    if (params instanceof Response) return params
    const ref = toSpaceRef(params.space)
    assertAuthority(session, ref, { action: 'read_self' })
    if (params.cursor !== undefined && !isValidDid(params.cursor)) {
      throw new PdsError('Malformed cursor', 'InvalidCursor')
    }
    const space = await requirePdsMemberspace(database, session.did, ref)
    const members = await database.listPdsSpaceMembers({
      spaceId: space.id,
      cursor: params.cursor,
      limit: params.limit
    })
    return xrpcJsonResponse(
      {
        cursor: members.at(-1)?.memberDid,
        members: members.map(({ memberDid, canRead, canWrite }) => ({
          did: memberDid,
          read: canRead,
          write: canWrite
        }))
      },
      { isHead: context.isHead }
    )
  }
)

// --- Record writes --------------------------------------------------------

const CreateRecordBody = z.object({
  space: Space,
  repo: z.string(),
  collection: Nsid,
  rkey: RecordKey.optional(),
  validate: z.boolean().optional(),
  record: RecordValue
})

// A single-record write: the body, the space, the account's own repo, no
// policy collection, then `run`.
const recordWrite = <
  T extends { space: string; repo: string; collection: string }
>(
  schema: z.ZodType<T>,
  run: (
    database: Database,
    session: PdsAccessPrincipal,
    ref: SpaceRef,
    body: T
  ) => Promise<Response>
) =>
  spaceMethod('write', async (database, session, { req }) => {
    const body = await readBody(req, schema)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertOwnRepo(session, body.repo)
    assertNotPdsSpacePolicyRecord(body.collection)
    return run(database, session, ref, body)
  })

/** `com.atproto.space.createRecord`. */
export const handleCreateSpaceRecord = recordWrite(
  CreateRecordBody,
  async (database, session, ref, body) => {
    assertSpace(session, ref, { action: 'create', collection: body.collection })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.create,
      async () => {
        const { results } = await applySpaceWrites(database, {
          did: session.did,
          ref,
          validate: body.validate,
          writes: [
            {
              action: 'create',
              collection: body.collection,
              rkey: body.rkey,
              record: body.record
            }
          ]
        })
        return xrpcJsonResponse(recordResult(results[0]))
      }
    )
  }
)

/**
 * `com.atproto.space.putRecord`: a create or an update, whichever the record
 * needs, and only that permission is asked for.
 */
export const handlePutSpaceRecord = recordWrite(
  CreateRecordBody.extend({ rkey: RecordKey }),
  (database, session, ref, body) => {
    assertCreateOrUpdate(session, ref, body.collection)
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.update,
      async () => {
        const { results } = await applySpaceWrites(database, {
          did: session.did,
          ref,
          validate: body.validate,
          writes: [
            {
              action: 'put',
              collection: body.collection,
              rkey: body.rkey,
              record: body.record
            }
          ],
          authorize: authorizeWrites(session, ref)
        })
        return xrpcJsonResponse(recordResult(results[0]))
      }
    )
  }
)

/** `com.atproto.space.deleteRecord`: a missing record is already deleted. */
export const handleDeleteSpaceRecord = recordWrite(
  z.object({
    space: Space,
    repo: z.string(),
    collection: Nsid,
    rkey: RecordKey
  }),
  async (database, session, ref, body) => {
    assertSpace(session, ref, { action: 'delete', collection: body.collection })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.delete,
      async () => {
        await applySpaceWrites(database, {
          did: session.did,
          ref,
          writes: [
            {
              action: 'delete',
              collection: body.collection,
              rkey: body.rkey,
              ifExists: true
            }
          ]
        })
        return xrpcJsonResponse({})
      }
    )
  }
)

const WRITE_TYPE = 'com.atproto.space.applyWrites'
const ApplyWritesBody = z.object({
  space: Space,
  repo: z.string(),
  validate: z.boolean().optional(),
  writes: z
    .array(
      z.discriminatedUnion('$type', [
        z.object({
          $type: z.literal(`${WRITE_TYPE}#create`),
          collection: Nsid,
          rkey: RecordKey.optional(),
          value: RecordValue
        }),
        z.object({
          $type: z.literal(`${WRITE_TYPE}#update`),
          collection: Nsid,
          rkey: RecordKey,
          value: RecordValue
        }),
        z.object({
          $type: z.literal(`${WRITE_TYPE}#delete`),
          collection: Nsid,
          rkey: RecordKey
        })
      ])
    )
    .max(MAX_PDS_WRITES_PER_COMMIT)
})

/** `com.atproto.space.applyWrites`: every write in one commit. */
export const handleApplySpaceWrites = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, ApplyWritesBody)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertOwnRepo(session, body.repo)
    // An empty batch runs no per-write check, so it needs some write grant
    // first; a non-empty one is refused by its own write's precise scope.
    if (body.writes.length === 0) {
      assertSomeWrite(session, ref, ['create', 'update', 'delete'])
    }
    const writes = body.writes.map((write): PdsSpaceWriteInput => {
      assertNotPdsSpacePolicyRecord(write.collection)
      const action = write.$type.slice(WRITE_TYPE.length + 1) as
        'create' | 'update' | 'delete'
      assertSpace(session, ref, { action, collection: write.collection })
      return 'value' in write
        ? {
            action: action as 'create' | 'update',
            collection: write.collection,
            rkey: write.rkey,
            record: write.value
          }
        : { action: 'delete', collection: write.collection, rkey: write.rkey }
    })
    const points = writes.reduce(
      (sum, write) => sum + PDS_WRITE_POINTS[write.action as 'create'],
      0
    )
    return withWriteLimit(database, session.did, points, async () => {
      const { results } = await applySpaceWrites(database, {
        did: session.did,
        ref,
        validate: body.validate,
        writes
      })
      return xrpcJsonResponse({
        results: results.map((result) => ({
          $type: `${WRITE_TYPE}#${result.action}Result`,
          ...recordResult(result)
        }))
      })
    })
  }
)

/** `com.atproto.space.clearRecords`: a delete of every stored collection. */
export const handleClearSpaceRecords = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(
      req,
      z.object({ space: Space, repo: z.string() })
    )
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertOwnRepo(session, body.repo)
    assertSomeWrite(session, ref, ['delete'])
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.delete,
      async () => {
        await clearSpaceRecords(database, {
          did: session.did,
          ref,
          authorize: authorizeWrites(session, ref)
        })
        return xrpcJsonResponse({})
      }
    )
  }
)

// --- Reads -------------------------------------------------------------

const RepoParams = z.object({ space: Space, repo: z.string() })

// A session reads its own repo alone: another one is `RepoNotFound`, the
// answer an absent one gets.
const assertSessionRead = (
  session: PdsAccessPrincipal,
  ref: SpaceRef,
  repo: string
) => {
  if (repo !== session.did) {
    throw new PdsError(`Could not find repo for DID: ${repo}`, 'RepoNotFound')
  }
  assertSpace(session, ref, { action: 'read_self' })
}

type SpaceRepoRead<T> = {
  database: Database
  context: PdsXrpcHandlerContext
  params: T
  ref: SpaceRef
  /** Null when `params.repo` holds no live copy of the space. */
  space: PdsSpace | null
  /** The MAC to answer with; always there for a credential when `space` is. */
  mac: CreateMacParams | undefined
}

// One of the seven repo reads: for the account's own session, or for a space
// credential on the repo of any account Spaces is on for (which spends the
// public sync budget, and must ask for a MAC of a space the repo holds where
// the method, one with a `macProfile`, can answer with one). A method that can varies on
// `Accept-Signature` in every answer, an error included (the reference adds
// it only after its own permission and repo checks).
const spaceRepoRead =
  <T extends { space: string; repo: string }>(
    schema: z.ZodType<T>,
    macProfile: MacProfile | null,
    run: (read: SpaceRepoRead<T>) => Promise<Response>
  ): PdsXrpcHandler =>
  async (context) => {
    const byCredential = isPdsSpaceCredentialRequest(context.req)
    const read = async (
      database: Database,
      authorize: (ref: SpaceRef, repo: string) => void | Promise<void>
    ): Promise<Response> => {
      const params = readParams(context, schema)
      if (params instanceof Response) return params
      const ref = toSpaceRef(params.space)
      await authorize(ref, params.repo)
      const row = await database.getPdsSpace({
        did: params.repo,
        uri: ref.toString()
      })
      const space = row && row.deletedAt === null ? row : null
      // Anyone may name a space of their own in a credential, so the KEM key
      // is used (and whether there is one shown) only for a space held here.
      const mac =
        macProfile && (space || !byCredential)
          ? await getPdsSpaceMacRequest(
              database,
              context.req,
              params.repo,
              macProfile,
              { required: byCredential }
            )
          : undefined
      return run({
        database,
        context,
        params,
        ref,
        space,
        mac
      })
    }
    const response = privateAnswer(
      byCredential
        ? await withPdsSpaceCredential(context, (database) =>
            read(database, (space, repo) =>
              requirePdsSpaceRepoCredential(database, context, { space, repo })
            )
          )
        : await withSpaceSession(context, 'read', (database, session) =>
            read(database, (ref, repo) => assertSessionRead(session, ref, repo))
          )
    )
    return macProfile ? varyOnPdsSpaceMac(response) : response
  }

const requireCommit = (space: PdsSpace | null, ref: SpaceRef): SpaceCommit => {
  const commit = space ? buildPdsSpaceCommit(space) : null
  if (!commit) {
    throw new PdsError(
      `Could not find repo for space: ${ref.toString()}`,
      'RepoNotFound'
    )
  }
  return commit
}

/** `com.atproto.space.getRecord`, with a record MAC when asked. */
export const handleGetSpaceRecord = spaceRepoRead(
  RepoParams.extend({ collection: Nsid, rkey: RecordKey }),
  RECORD_MAC_PROFILE,
  async ({ database, context, params, ref, space, mac }) => {
    const uri = ref
      .recordUri(
        params.repo as never,
        params.collection as NsidString,
        params.rkey as RecordKeyString
      )
      .toString()
    const record = space
      ? await database.getPdsSpaceRecord({
          spaceId: space.id,
          collection: params.collection,
          rkey: params.rkey
        })
      : null
    if (!record?.value) {
      throw new PdsError(`Could not locate record: ${uri}`, 'RecordNotFound')
    }
    return withPdsSpaceMac(
      xrpcJsonResponse(
        { uri, cid: record.cid, value: recordValue(record.value) },
        { isHead: context.isHead }
      ),
      RECORD_MAC_PROFILE,
      mac,
      { uri, cid: parseCid(record.cid, { flavor: 'cbor' }) }
    )
  }
)

const cursorOrInvalid = (cursor: string | undefined, valid: boolean) => {
  if (cursor !== undefined && !valid) {
    throw new PdsError('Malformed cursor', 'InvalidCursor')
  }
  return cursor
}

/**
 * `com.atproto.space.listRecords`: in descending path order, as the
 * reference PDS lists them; the cursor is the last record's path.
 */
export const handleListSpaceRecords = spaceRepoRead(
  RepoParams.extend({
    collection: Nsid.optional(),
    limit: Limit(1000, 50),
    cursor: Cursor,
    excludeValues: Flag
  }),
  null,
  async ({ database, context, params, space }) => {
    const [cursorCollection, cursorRkey, ...rest] = (params.cursor ?? '').split(
      '/'
    )
    const cursor = cursorOrInvalid(
      params.cursor,
      rest.length === 0 &&
        isValidNsid(cursorCollection) &&
        isValidRecordKey(cursorRkey ?? '')
    )
    const { records, cursor: next } = space
      ? await database.listPdsSpaceRecords({
          spaceId: space.id,
          collection: params.collection,
          cursor,
          limit: params.limit,
          excludeValues: params.excludeValues,
          reverse: true
        })
      : { records: [], cursor: undefined }
    return xrpcJsonResponse(
      {
        cursor: next,
        records: records.map((record) => ({
          collection: record.collection,
          rkey: record.rkey,
          cid: record.cid,
          value: record.value ? recordValue(record.value) : undefined
        }))
      },
      { isHead: context.isHead }
    )
  }
)

/** `com.atproto.space.getLatestCommit`, with a commit MAC when asked. */
export const handleGetSpaceLatestCommit = spaceRepoRead(
  RepoParams,
  COMMIT_MAC_PROFILE,
  async ({ context, ref, space, mac }) => {
    const commit = requireCommit(space, ref)
    return withPdsSpaceMac(
      xrpcJsonResponse({ commit: toJson(commit) }, { isHead: context.isHead }),
      COMMIT_MAC_PROFILE,
      mac,
      { commit }
    )
  }
)

// The space's records in path order, a page at a time, as a STAR needs them.
async function* streamSpaceRecords(
  database: Database,
  spaceId: number
): AsyncGenerator<SerializedRecord> {
  let cursor: string | undefined
  do {
    const page = await database.listPdsSpaceRecords({
      spaceId,
      cursor,
      limit: STAR_PAGE_SIZE
    })
    for (const record of page.records) {
      yield {
        collection: record.collection as NsidString,
        rkey: record.rkey as RecordKeyString,
        bytes: record.value as Uint8Array
      }
    }
    cursor = page.cursor
  } while (cursor !== undefined)
}

/**
 * `com.atproto.space.getRepo`: the space repo as a STAR archive, its records
 * paged out as it streams, with a commit MAC when asked.
 */
export const handleGetSpaceRepo = spaceRepoRead(
  RepoParams,
  COMMIT_MAC_PROFILE,
  async ({ database, context, ref, space, mac }) => {
    const commit = requireCommit(space, ref)
    const archive = writeRepoStar(
      commit,
      streamSpaceRecords(database, (space as PdsSpace).id)
    )
    return withPdsSpaceMac(
      await xrpcCarResponse(archive, {
        isHead: context.isHead,
        contentType: STAR_CONTENT_TYPE
      }),
      COMMIT_MAC_PROFILE,
      mac,
      { commit }
    )
  }
)

/**
 * `com.atproto.space.listRepoOps`: ops after `since` in commit order, each
 * with its value while the record still has that CID, and the latest commit.
 */
export const handleListSpaceRepoOps = spaceRepoRead(
  RepoParams.extend({
    since: z.string().optional(),
    limit: Limit(1000, 100),
    cursor: Cursor,
    excludeValues: Flag
  }),
  COMMIT_MAC_PROFILE,
  async ({ database, context, params, ref, space, mac }) => {
    // `rev/idx`, read as the reference reads it (`parseInt` of the index).
    const [cursorRev, cursorIdx] = (params.cursor ?? '').split('/')
    const parsedIdx = parseInt(cursorIdx, 10)
    cursorOrInvalid(params.cursor, !Number.isNaN(parsedIdx))
    // The `idx` column is a 32-bit integer: clamp, so an index past either
    // end pages as it does on the reference (no op of that rev is beyond it)
    // instead of failing the query on PostgreSQL.
    const idx = Math.min(Math.max(parsedIdx, -(2 ** 31)), 2 ** 31 - 1)
    const commit = requireCommit(space, ref)
    // Ops up to the commit read above, so a write landing since never puts
    // ops past the commit this page returns.
    const { ops, cursor } = await database.listPdsSpaceRecordOps({
      spaceId: (space as PdsSpace).id,
      since: params.since,
      after: params.cursor ? { rev: cursorRev, idx } : undefined,
      limit: params.limit,
      includeValues: !params.excludeValues,
      untilRev: commit.rev
    })
    return withPdsSpaceMac(
      xrpcJsonResponse(
        {
          ops: ops.map((op) => ({
            rev: op.rev,
            collection: op.collection,
            rkey: op.rkey,
            cid: op.cid,
            prev: op.prev,
            value: op.value ? recordValue(op.value) : undefined
          })),
          cursor: cursor ? `${cursor.rev}/${cursor.idx}` : undefined,
          commit: toJson(commit)
        },
        { isHead: context.isHead }
      ),
      COMMIT_MAC_PROFILE,
      mac,
      { commit }
    )
  }
)

const blobNotFound = () => new PdsError('Blob not found', 'BlobNotFound')

/**
 * `com.atproto.space.getBlob`: the bytes only while a record of this space
 * names the blob, so it says nothing about any other blob of the account.
 */
export const handleGetSpaceBlob = spaceRepoRead(
  RepoParams.extend({ cid: z.string() }),
  null,
  async ({ database, context, params, space }) => {
    // Parsed after the permission, as the reference does: a malformed CID is
    // `InvalidRequest`, and one in another base finds the blob by its
    // canonical form.
    const cid = parseCidSafe(params.cid)
    if (!cid) throw new PdsError('Invalid cid', 'InvalidRequest')
    const blob = space
      ? await database.getPdsSpaceBlob({
          did: params.repo,
          spaceId: space.id,
          cid: cid.toString()
        })
      : null
    if (!blob) throw blobNotFound()
    const stream = await resolvePdsBlobObjectStore().openRead(blob.storageKey)
    if (!stream) throw blobNotFound()
    return xrpcBlobResponse({
      stream,
      mimeType: blob.mimeType,
      size: blob.size,
      isHead: context.isHead
    })
  }
)

/** `com.atproto.space.listBlobs`: the blobs this space's records name. */
export const handleListSpaceBlobs = spaceRepoRead(
  RepoParams.extend({
    limit: Limit(1000, 500),
    cursor: Cursor
  }),
  null,
  async ({ database, context, params, space }) => {
    const page = space
      ? await database.listPdsSpaceBlobs({
          spaceId: space.id,
          cursor: params.cursor,
          limit: params.limit
        })
      : { cids: [], cursor: undefined }
    return xrpcJsonResponse(page, { isHead: context.isHead })
  }
)

// A call checked with a stranger's key can end with the lookups spent.
const errorAnswer = (error: unknown): Response =>
  error instanceof PdsSpaceLookupLimitError
    ? error.toResponse()
    : xrpcErrorFromThrown(error)

// --- Space host -----------------------------------------------------------

/**
 * `com.atproto.space.getDelegationToken`: the one method a session may call
 * about another account's space, since its authority decides what the token is
 * good for.
 */
export const handleGetSpaceDelegationToken = spaceMethod(
  'delegate',
  async (database, session, context) => {
    const params = readParams(context, z.object({ space: Space }))
    if (params instanceof Response) return params
    const ref = toSpaceRef(params.space)
    assertPdsSpacePermission(session, ref, { action: 'read' })
    const limit = await consumePdsSpaceTokenRateLimit(database, session.did)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        context.isHead,
        limit
      )
    }
    const token = await createPdsSpaceDelegationToken(database, {
      did: session.did,
      ref
    })
    return withXrpcRateLimitHeaders(
      xrpcJsonResponse({ token }, { isHead: context.isHead }),
      limit
    )
  }
)

// A P-256 did:key is 57 characters. Decoding one takes time quadratic in its
// length, and anyone may send it.
const MAX_CREDENTIAL_KEY_LENGTH = 128
// The columns' lengths, which the lexicon's `maxLength` counts in bytes.
const MAX_NOTIFY_ENDPOINT_BYTES = 2048
const MAX_NOTIFY_TOKEN_BYTES = 512

// PostgreSQL stores no NUL in a text column.
const StoredText = (maxBytes: number) =>
  z
    .string()
    .refine(
      (value) => Buffer.byteLength(value) <= maxBytes,
      `Longer than ${maxBytes} bytes`
    )
    .refine((value) => !value.includes('\0'), 'Contains a NUL character')

const AuthorizeSpaceSyncBody = z.object({
  space: Space,
  credentialKey: z.string(),
  delegationToken: z.string().optional(),
  clientAttestation: z.string().optional(),
  notify: z
    .object({
      endpoint: StoredText(MAX_NOTIFY_ENDPOINT_BYTES).refine(
        isValidUri,
        'Invalid URI'
      ),
      token: StoredText(MAX_NOTIFY_TOKEN_BYTES)
    })
    .optional()
})

/**
 * `com.atproto.space.authorizeSpaceSync`: a sync service trades an account's
 * delegation token, and proof of its app where the space asks for it, for a
 * credential to read a space hosted here
 * (`authorizePdsSpaceSync`). No session: counted per client address first.
 */
export const handleAuthorizeSpaceSync: PdsXrpcHandler = async ({
  req,
  pdsDomain
}) => {
  const database = getDatabase()
  if (!database) return privateAnswer(xrpcInternalErrorResponse())
  const answer = async (): Promise<Response> => {
    const limit = await consumePdsSpaceSyncClientLimit(database, req)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        false,
        limit
      )
    }
    const body = await readBody(req, AuthorizeSpaceSyncBody, MAX_JSON_BYTES)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    const { credentialKey } = body
    if (
      credentialKey.length > MAX_CREDENTIAL_KEY_LENGTH ||
      !isP256DidKey(credentialKey)
    ) {
      return invalidRequest('credentialKey must be a P-256 did:key')
    }
    const authorized = await authorizePdsSpaceSync(database, req, pdsDomain, {
      ref,
      credentialKey,
      delegationToken: body.delegationToken,
      clientAttestation: body.clientAttestation,
      notify: body.notify
    })
    if (authorized instanceof Response) return authorized
    return withXrpcRateLimitHeaders(xrpcJsonResponse(authorized), limit)
  }
  try {
    return privateAnswer(await answer())
  } catch (error) {
    return privateAnswer(errorAnswer(error))
  }
}

const ListWritersParams = z.object({
  space: Space,
  limit: Limit(1000, 100),
  cursor: Cursor
})

/**
 * `com.atproto.space.listWriters`: who wrote to a space hosted here, and who
 * was removed, in `spaceRev` order, for a space credential used at the space's
 * authority. The cursor is the last row's `spaceRev`, the last page's too: a
 * sync service asks again from there.
 */
export const handleListSpaceWriters: PdsXrpcHandler = async (context) =>
  privateAnswer(
    await withPdsSpaceCredential(context, async (database) => {
      const params = readParams(context, ListWritersParams)
      if (params instanceof Response) return params
      const ref = toSpaceRef(params.space)
      await requirePdsSpaceCredential(database, context.req, {
        space: ref,
        audience: ref.spaceDid,
        assertHost: async () => {
          await requirePdsSpaceHost(database, context.pdsDomain, ref)
        }
      })
      const cursor = cursorOrInvalid(
        params.cursor,
        isValidTid(params.cursor ?? '')
      )
      const space = await requirePdsSpace(database, ref.spaceDid, ref)
      const writers = await database.listPdsSpaceWriters({
        spaceId: space.id,
        cursor,
        limit: params.limit
      })
      return xrpcJsonResponse(
        {
          cursor: writers.at(-1)?.spaceRev,
          repos: writers.map((writer) =>
            writer.removedAt === null
              ? {
                  $type: 'com.atproto.space.defs#repoWrite',
                  repo: writer.writerDid,
                  repoRev: writer.repoRev,
                  data: toJson(writer.data),
                  spaceRev: writer.spaceRev
                }
              : {
                  $type: 'com.atproto.space.defs#repoRemoved',
                  repo: writer.writerDid,
                  spaceRev: writer.spaceRev
                }
          )
        },
        { isHead: context.isHead }
      )
    })
  )

/** `com.atproto.space.removeWriter`. */
export const handleRemoveSpaceWriter = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(
      req,
      z.object({ space: Space, repo: MemberDid })
    )
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'update' })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.delete,
      async () => {
        await removePdsSpaceWriterForAccount(database, {
          did: session.did,
          ref,
          writerDid: body.repo
        })
        return xrpcEmptyResponse()
      }
    )
  }
)

// --- Notices ------------------------------------------------------------

// Twice a credential's longest lifetime: one dated ahead by an authority whose
// clock is fast becomes good here later than the notice about it.
const REVOKED_CREDENTIAL_TTL_MS = 2 * SPACE_CREDENTIAL_MAX_AGE_SEC * 1000

const CredentialsRevokedBody = z.object({
  space: Space,
  credentials: z.array(z.string().min(1)).min(1).max(100)
})

const forbidden = (message: string) => new PdsError(message, 'Forbidden', 403)

const writerForbidden = () =>
  forbidden('Repo is not authorized to write to the space')

// One method another server calls about a space: `readNotice` reads the body and
// refuses a call this server has no use for before the caller's key is looked
// up (`requirePdsInboundServiceAuth`); once the token is verified, the caller
// spends one of its own calls (`spend`) and `run` acts on the notice.
const spaceNotice =
  <T extends { iss: string }>(
    readNotice: (
      database: Database,
      req: PdsXrpcHandlerContext['req'],
      pdsDomain: BlueskyPdsDomainConfig,
      claims: PdsInboundServiceClaims
    ) => Promise<T | Response>,
    spend: (database: Database, iss: string) => Promise<PdsRateLimitResult>,
    run: (database: Database, notice: T) => Promise<PdsRateLimitResult | void>
  ): PdsXrpcHandler =>
  async ({ req, pdsDomain, nsid }) => {
    const database = getDatabase()
    if (!database) return privateAnswer(xrpcInternalErrorResponse())
    const answer = async (): Promise<Response> => {
      const attempts = await consumePdsServiceAuthClientLimit(
        database,
        req,
        pdsDomain.domain
      )
      if (!attempts.allowed) return tooMany(attempts)
      const notice = await requirePdsInboundServiceAuth(
        database,
        req,
        nsid,
        (claims) => readNotice(database, req, pdsDomain, claims)
      )
      if (notice instanceof Response) return notice
      const limit = await spend(database, notice.iss)
      if (!limit.allowed) return tooMany(limit)
      const refused = await run(database, notice)
      if (refused && !refused.allowed) return tooMany(refused)
      return withXrpcRateLimitHeaders(xrpcEmptyResponse(), limit)
    }
    try {
      return privateAnswer(await answer())
    } catch (error) {
      return privateAnswer(errorAnswer(error))
    }
  }

// Whether a space hosted here has the account on its member list.
const isMemberHere = async (
  database: Database,
  { authorityDid, uri, did }: { authorityDid: string; uri: string; did: string }
): Promise<boolean> => {
  const space = await database.getPdsSpace({ did: authorityDid, uri })
  return (
    space !== null &&
    (await database.getPdsSpaceMember({
      spaceId: space.id,
      memberDid: did
    })) !== null
  )
}

/**
 * `com.atproto.space.notifyCredentialsRevoked`: a space's authority names the
 * credentials (`jti`s) of that space to refuse here from now on. The call's
 * service auth must be the authority's own, for an account hosted on this
 * domain that may use Spaces (turned off or taken down included); any other
 * account is refused as one that is not here, before its key is looked up.
 *
 * Kept whether or not the account has a copy of another authority's space: it
 * may write its first record there at any time, and a credential revoked before
 * that would read it. Any DID may send such a notice, so those have a budget of
 * the account's too, and each sender a share of it; a notice about a space that
 * counts the account among its members does not spend it, where this server has
 * the member list. The account's own space must exist (a deleted one counts):
 * only this server issues its credentials.
 */
export const handleNotifySpaceCredentialsRevoked = spaceNotice(
  async (database, req, pdsDomain, { iss, aud }) => {
    const body = await readBody(req, CredentialsRevokedBody, MAX_JSON_BYTES)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    if (iss !== ref.spaceDid) {
      throw forbidden('Revocation issuer is not the space authority')
    }
    const repo = isPdsSpacesAllowedDid(pdsDomain, aud)
      ? await database.getPdsRepo({ did: aud })
      : null
    if (
      !repo ||
      repo.domain !== pdsDomain.domain ||
      repo.status === 'deleted'
    ) {
      throw forbidden('Revocation audience does not match a repo hosted here')
    }
    return { iss, aud, space: ref.toString(), jtis: body.credentials }
  },
  consumePdsSpaceRevocationRateLimit,
  async (database, { iss, aud, space, jtis }) => {
    if (
      !(await database.getPdsSpace({ did: aud, uri: space })) &&
      !(await isMemberHere(database, {
        authorityDid: iss,
        uri: space,
        did: aud
      }))
    ) {
      if (iss === aud) return
      const limit = await consumePdsSpaceUnheldRevocationRateLimit(database, {
        iss,
        did: aud
      })
      if (!limit.allowed) return limit
    }
    await database.addPdsSpaceRevokedCredentials({
      space,
      jtis,
      expiresAt: Date.now() + REVOKED_CREDENTIAL_TTL_MS
    })
  }
)

// The digest of a set hash (`LtHash`), as the lexicon's JSON spells bytes.
const SET_HASH_DIGEST_BYTES = 32
const SetHashDigest = z
  .object({ $bytes: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Not base64') })
  .transform(({ $bytes }) => Buffer.from($bytes, 'base64'))
  .refine(
    (data) => data.length === SET_HASH_DIGEST_BYTES,
    `Expected ${SET_HASH_DIGEST_BYTES} bytes`
  )

const RepoUpdateBody = z.object({
  space: Space,
  repo: Did.max(MAX_PDS_SPACE_DID_LENGTH),
  repoRev: z.string().refine(isValidTid, 'Invalid TID'),
  data: SetHashDigest
})

// How far a commit's rev may be ahead of this server's clock.
const MAX_REV_AHEAD_MS = 5 * 60 * 1000

/**
 * `com.atproto.space.notifyRepoUpdate`: a writer's server tells the space's
 * authority, hosted here, where the writer's repo now stands. The service auth
 * must be the writer's own, for the authority. An authority that is not here,
 * or that `spaces.allowDids` does not list, is `SpaceNotFound` before the
 * writer's key is looked up; one turned off or taken down still tracks its
 * writers. Past that every writer's key is looked up, whether or not the space
 * exists, and one its policy refuses is `403 Forbidden`, as it is about a space
 * that does not exist (the reference answers `SpaceNotFound` there), so it
 * learns nothing about the space. An account hosted here that may not use
 * Spaces is refused the same way. A writer that only an open policy lets in
 * shares a budget with all others like it, and a new one is `TooManyWriters`
 * once the space has `MAX_PDS_SPACE_WRITERS`.
 */
export const handleNotifySpaceRepoUpdate = spaceNotice(
  async (database, req, pdsDomain, { iss, aud }) => {
    const body = await readBody(req, RepoUpdateBody, MAX_JSON_BYTES)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    if (iss !== body.repo) {
      throw forbidden('Notification iss does not match the repo')
    }
    if (aud !== ref.spaceDid && aud !== spaceHostAud(ref.spaceDid)) {
      throw forbidden('Notification aud does not match the space authority')
    }
    const host = isPdsSpacesAllowedDid(pdsDomain, ref.spaceDid)
      ? await database.getPdsRepo({ did: ref.spaceDid })
      : null
    if (!isHostedPdsRepo(host) || host.domain !== pdsDomain.domain) {
      throw new PdsSpaceNotFoundError()
    }
    if ((await findPdsSpaceAuthority(database, iss)) === 'unserved') {
      throw writerForbidden()
    }
    return { iss, ref, repoRev: body.repoRev, data: body.data }
  },
  consumePdsSpaceNotifyRateLimit,
  async (database, { iss, ref, repoRev, data }) => {
    if (TID.fromStr(repoRev).timestamp() / 1000 > Date.now() + MAX_REV_AHEAD_MS)
      throw new PdsError('Repo revision is in the future', 'FutureRev')
    const target = { authorityDid: ref.spaceDid, uri: ref.toString() }
    const mayWrite = mayWritePdsSpace({ authorityDid: ref.spaceDid, did: iss })
    if (iss !== ref.spaceDid) {
      const space = await database.getPdsSpace({
        did: ref.spaceDid,
        uri: target.uri
      })
      const isStranger =
        space !== null &&
        mayWrite(space.policy, null) &&
        !(await isMemberHere(database, { ...target, did: iss }))
      if (isStranger) {
        const limit = await consumePdsSpaceStrangerUpdateRateLimit(
          database,
          target.uri
        )
        if (!limit.allowed) return limit
      }
    }
    const outcome = await database.recordPdsSpaceWriter({
      ...target,
      writerDid: iss,
      repoRev,
      data,
      nextSpaceRev: nextPdsSpaceRev,
      mayWrite,
      maxWriters: MAX_PDS_SPACE_WRITERS
    })
    if (outcome.status === 'recorded') {
      return queuePdsSpaceUpdate(database, outcome.update)
    }
    if (outcome.status === 'full') {
      throw new PdsError(
        `The space takes ${MAX_PDS_SPACE_WRITERS} writers`,
        'TooManyWriters'
      )
    }
    if (outcome.status === 'notFound' && iss === ref.spaceDid) {
      throw new PdsSpaceNotFoundError()
    }
    throw writerForbidden()
  }
)
