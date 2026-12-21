import { TID } from '@atproto/common'
import { lexToJson } from '@atproto/lex-json'
import {
  SpacePermission,
  type SpacePermissionMatchOperation
} from '@atproto/oauth-scopes'
import { LtHash } from '@atproto/space'
import {
  type NsidString,
  type RecordKeyString,
  SpaceRef,
  isValidDid,
  isValidNsid,
  isValidRecordKey
} from '@atproto/syntax'
import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import {
  type PdsAccessPrincipal,
  assertPdsPermission
} from '@/lib/services/pds/bearerAuth'
import {
  MAX_PDS_NSID_LENGTH,
  MAX_PDS_WRITES_PER_COMMIT
} from '@/lib/services/pds/constants'
import type {
  PdsXrpcHandler,
  PdsXrpcHandlerContext
} from '@/lib/services/pds/dispatch'
import { PdsError } from '@/lib/services/pds/errors'
import {
  PDS_WRITE_POINTS,
  consumePdsSpaceWriteRateLimit
} from '@/lib/services/pds/rateLimit'
import { readBody } from '@/lib/services/pds/writeXrpc'
import {
  withXrpcRateLimitHeaders,
  xrpcEmptyResponse,
  xrpcErrorResponse,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from '@/lib/services/pds/xrpc'

import {
  type PdsSpaceAccess,
  assertPdsSpacePermission,
  withSpaceSession
} from './auth'
import { assertNotPdsSpacePolicyRecord } from './policy'
import { toSpaceRef } from './ref'
import {
  type PdsSpaceWriteAction,
  type PdsSpaceWriteInput,
  type PdsSpaceWriteResult,
  applySpaceWrites,
  clearSpaceRecords,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount,
  requirePdsSpace,
  updatePdsSpaceForAccount
} from './repo'

// The account's own atproto Spaces methods (`com.atproto.space.*`, stage 1:
// personal spaces only), with the shapes, checks and error names of the
// reference PDS's handlers. Every answer is private to the session. The
// record, repo and blob reads have no handler yet, so they answer 501.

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

// One Spaces method: the session (`withSpaceSession`), then `run`; every
// answer, a refusal included, is `Cache-Control: private, no-store`.
const spaceMethod =
  (
    access: PdsSpaceAccess,
    run: (
      database: Database,
      session: PdsAccessPrincipal,
      context: PdsXrpcHandlerContext
    ) => Promise<Response>
  ): PdsXrpcHandler =>
  async (context) => {
    const response = await withSpaceSession(
      context,
      access,
      (database, session) => run(database, session, context)
    )
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }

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

// Spends a write's points of the account's Spaces budget, then runs it.
const withWriteLimit = async (
  database: Database,
  did: string,
  points: number,
  run: () => Promise<Response>
): Promise<Response> => {
  const limit = await consumePdsSpaceWriteRateLimit(database, did, points)
  if (!limit.allowed) {
    return xrpcRateLimitExceededResponse(limit.retryAfterSeconds, false, limit)
  }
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

// A batch needs some write grant in the space before anything is looked up
// (`clearRecords` a delete, `applyWrites` any write, even for no writes), so
// a session without one gets the same refusal whether or not the space
// exists; each write's own collection is checked after.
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

/** `com.atproto.space.updateSpace`: personalspace stays the only policy. */
export const handleUpdateSpace = spaceMethod(
  'write',
  async (database, session, { req }) => {
    const body = await readBody(req, UpdateSpaceBody)
    if (body instanceof Response) return body
    const ref = toSpaceRef(body.space)
    assertAuthority(session, ref, { manage: 'update' })
    return withWriteLimit(
      database,
      session.did,
      PDS_WRITE_POINTS.update,
      async () => {
        await updatePdsSpaceForAccount(database, {
          did: session.did,
          ref,
          policy: body.policy
        })
        return xrpcEmptyResponse()
      }
    )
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
  cursor: z.string().optional()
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
    assertPdsPermission(session, (permissions) =>
      permissions.assertSpace(
        {
          spaceType: params.spaceType ?? '*',
          authority: params.spaceDid ?? '*',
          skey: '*'
        } as never,
        { action: 'read_self' }
      )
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
    assertSomeWrite(session, ref, ['create', 'update', 'delete'])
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
