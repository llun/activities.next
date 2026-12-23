import { TID } from '@atproto/common'
import type { Cid, TypedBlobRef } from '@atproto/lex-data'
import { parseCid } from '@atproto/lex-data'
import { RepoCommit, type SpaceCommit } from '@atproto/space'
import {
  type DidString,
  type NsidString,
  type RecordKeyString,
  SpaceRef,
  isValidNsid,
  isValidRecordKey
} from '@atproto/syntax'

import type {
  CommitPdsSpaceWriteParams,
  ConfigurePdsSpaceParams,
  PdsBlob,
  PdsSpace,
  PdsSpaceCommit,
  PdsSpaceMember,
  PdsSpaceUpdate,
  PdsSpaceWriteOp
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import {
  PDS_BLOB_REPO_LOCK_TTL_MS,
  deletePdsBlobFilesBestEffort
} from '@/lib/services/pds/blobStorage'
import {
  MAX_PDS_FOREIGN_SPACES,
  MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY,
  MAX_PDS_SPACE_MEMBERS,
  MAX_PDS_SPACE_WRITERS
} from '@/lib/services/pds/constants'
import { PdsError, PdsValidationError } from '@/lib/services/pds/errors'
import {
  type PdsValidationStatus,
  validatePdsRecord
} from '@/lib/services/pds/lexicons'
import { withPdsRepoLock } from '@/lib/services/pds/lock'
import { refusePdsWriteWhileMoving } from '@/lib/services/pds/moveGuard'
import { preparePdsRecordPayload } from '@/lib/services/pds/prepare'
import {
  PDS_WRITE_POINTS,
  type PdsRateLimitResult,
  consumePdsSpaceMemberRemovalRateLimit,
  consumePdsSpaceWriteRateLimit
} from '@/lib/services/pds/rateLimit'
import { assertPdsRepoAvailable } from '@/lib/services/pds/reads'

import { ensurePdsKemKey, ensurePdsKemKeyLocked } from './kem'
import { queuePdsSpaceNotices } from './noticeQueue'
import { findPdsSpaceAuthority, queuePdsSpaceRepoUpdate } from './notify'
import {
  MEMBER_COLLECTION,
  POLICY_COLLECTION,
  POLICY_RKEY,
  PUBLISHED_COLLECTIONS,
  arePdsSpaceMembersPublished,
  assertNotPdsSpacePolicyRecord,
  doesPdsSpacePolicyOnlyClose,
  isPdsMemberspace,
  isPdsSpacePolicyPublished,
  isSamePdsSpacePolicyType,
  mayWritePdsSpace,
  normalizePdsSpacePolicy,
  pdsSpaceMemberRecordKey
} from './policy'
import { PdsSpaceNotFoundError, assertPdsSpaceAuthorityLength } from './ref'
import { queuePdsSpaceUpdate } from './syncers'
import { nextPdsSpaceRev } from './writers'

// The write engine of an account's own repo in a space, whoever is the space's
// authority: the reference PDS's `SpaceTransactor.applyWrites` on our tables.
// Space records never touch the public repo (`pds_records`, blocks, events,
// backlinks, native copies).

/** One write of a space commit, as an app asks for it. */
export type PdsSpaceWriteInput =
  | {
      /** `put` is a create or an update, whichever the record needs. */
      action: 'create' | 'update' | 'put'
      collection: string
      rkey?: string
      record: Record<string, unknown>
    }
  | {
      action: 'delete'
      collection: string
      rkey: string
      /** A missing record is skipped (`deleteRecord`), not `RecordNotFound`. */
      ifExists?: boolean
    }

/** A write's action once the stored record decided a `put`. */
export type PdsSpaceWriteAction = {
  action: 'create' | 'update' | 'delete'
  collection: string
}

export type PdsSpaceWriteResult =
  | {
      action: 'create' | 'update'
      uri: string
      cid: string
      validationStatus?: PdsValidationStatus
    }
  | { action: 'delete' }

type PreparedSpaceWrite = {
  input: PdsSpaceWriteInput
  collection: NsidString
  rkey: RecordKeyString
  uri: string
  path: string
  record?: {
    cid: Cid
    bytes: Uint8Array
    blobs: TypedBlobRef[]
    blobCids: string[]
    validationStatus?: PdsValidationStatus
  }
}

export class PdsSpaceRecordNotFoundError extends PdsError {
  constructor(path: string) {
    super(`Record not found: ${path}`, 'RecordNotFound', 400)
  }
}

const parseCborCid = (cid: string): Cid => parseCid(cid, { flavor: 'cbor' })

/**
 * Under the repo lock, the account may still write: the session was checked
 * before the lock, so a deactivation, takedown or move out that landed since
 * refuses the write here, as the public commit path re-checks its repo.
 */
export const withWritableSpaceRepo = <T>(
  database: Database,
  did: string,
  run: () => Promise<T>,
  options?: { ttlMs?: number }
): Promise<T> =>
  withPdsRepoLock(
    database,
    did,
    async () => {
      await assertPdsRepoAvailable(database, { did })
      await refusePdsWriteWhileMoving(database, did)
      return run()
    },
    options
  )

/** The commit a space repo's stored state describes, or null before a write. */
export const buildPdsSpaceCommit = (
  space: Pick<PdsSpace, 'did' | 'uri' | 'setHash' | 'rev'>
): SpaceCommit | null =>
  space.setHash && space.rev
    ? RepoCommit.fromState(space.setHash).toCommit({
        space: space.uri as SpaceCommit['space'],
        repo: space.did as DidString,
        rev: space.rev
      })
    : null

/** The account's live copy of the space at `ref`, or `SpaceNotFound`. */
export const requirePdsSpace = async (
  database: Database,
  did: string,
  ref: SpaceRef
): Promise<PdsSpace> => {
  const space = await database.getPdsSpace({ did, uri: ref.toString() })
  if (!space || space.deletedAt !== null) throw new PdsSpaceNotFoundError()
  return space
}

// The space a write goes to. The account's own must exist; its copy of another
// authority's is created by the first commit (null until then), and nobody asks
// the authority whether there is such a space, as on the reference PDS.
const findWritableSpace = async (
  database: Database,
  did: string,
  ref: SpaceRef
): Promise<PdsSpace | null> => {
  if (ref.spaceDid === did) return requirePdsSpace(database, did, ref)
  return database.getPdsSpace({ did, uri: ref.toString() })
}

const prepareSpaceWrite = async (
  did: string,
  ref: SpaceRef,
  input: PdsSpaceWriteInput,
  validate: boolean | undefined
): Promise<PreparedSpaceWrite> => {
  assertNotPdsSpacePolicyRecord(input.collection)
  if (!isValidNsid(input.collection)) {
    throw new PdsValidationError(`Invalid collection NSID: ${input.collection}`)
  }
  if (input.rkey !== undefined && !isValidRecordKey(input.rkey)) {
    throw new PdsValidationError(`Invalid record key: ${input.rkey}`)
  }
  const collection = input.collection as NsidString
  const rkey = (input.rkey ?? TID.nextStr()) as RecordKeyString
  const uri = ref.recordUri(did as DidString, collection, rkey).toString()
  const base = { input, collection, rkey, uri, path: `${collection}/${rkey}` }
  if (input.action === 'delete') return base
  const validationStatus = validatePdsRecord({
    collection,
    rkey: input.rkey,
    record: input.record,
    validate
  })
  const payload = await preparePdsRecordPayload({
    did,
    collection,
    rkey,
    record: input.record,
    uri
  })
  return {
    ...base,
    record: {
      cid: payload.cid,
      bytes: payload.bytes,
      blobs: payload.blobs,
      blobCids: payload.blobCids,
      validationStatus
    }
  }
}

// Every blob a record names must be one this account stored, with the type
// and size the record claims, as a public write checks it.
const assertStoredBlobs = async (
  database: Database,
  did: string,
  writes: PreparedSpaceWrite[]
) => {
  const stored = new Map<string, PdsBlob | null>()
  for (const write of writes) {
    for (const blob of write.record?.blobs ?? []) {
      const cid = blob.ref.toString()
      if (!stored.has(cid)) {
        stored.set(
          cid,
          await database.getPdsBlob({ did, cid, includeUnreferenced: true })
        )
      }
      const row = stored.get(cid)
      if (!row || row.mimeType !== blob.mimeType || row.size !== blob.size) {
        throw new PdsValidationError(`Could not find blob: ${cid}`)
      }
    }
  }
}

type LockedSpaceCommit = {
  rev: string
  /**
   * The commit another server's authority is to hear of, or the app of a
   * managed space hosted here is to be asked about.
   */
  notify: { spaceId: number; rev: string } | null
  /** What the space's sync services are to hear, when it is hosted here. */
  update: PdsSpaceUpdate | null
}

type SpaceRepoState = Pick<PdsSpace, 'setHash' | 'rev'> | null

/**
 * The commit of `ops` onto a space repo at `state`. `kept` are the records a
 * clear leaves, which is then all the new state holds before `ops`. `tracked`
 * says this server hosts the space's authority too, and so counts the writer.
 */
const buildCommit = (
  did: string,
  ref: SpaceRef,
  state: SpaceRepoState,
  ops: PdsSpaceWriteOp[],
  { kept, tracked }: { kept?: PdsSpaceWriteOp[]; tracked: boolean }
): PdsSpaceCommit => {
  const commit = RepoCommit.fromState(kept ? null : (state?.setHash ?? null))
  for (const op of [...(kept ?? []), ...ops]) {
    commit.applyOp({
      collection: op.collection as NsidString,
      rkey: op.rkey as RecordKeyString,
      cid: op.cid ? parseCborCid(op.cid) : null,
      prev: op.prev ? parseCborCid(op.prev) : null
    })
  }
  return {
    expectedRev: state?.rev ?? null,
    rev: TID.nextStr(state?.rev ?? undefined),
    setHash: commit.setHash.state(),
    ops,
    ...(kept
      ? { clear: { keep: ref.spaceDid === did ? PUBLISHED_COLLECTIONS : [] } }
      : {}),
    ...(tracked
      ? {
          writer: {
            data: commit.setHash.digest(),
            nextSpaceRev: nextPdsSpaceRev,
            mayWrite: mayWritePdsSpace({ authorityDid: ref.spaceDid, did }),
            maxWriters: MAX_PDS_SPACE_WRITERS
          }
        }
      : {})
  }
}

const commitLocked = async (
  database: Database,
  did: string,
  ref: SpaceRef,
  space: PdsSpace | null,
  ops: PdsSpaceWriteOp[],
  { kept }: { kept?: PdsSpaceWriteOp[] } = {}
): Promise<LockedSpaceCommit> => {
  const authority =
    ref.spaceDid === did
      ? 'here'
      : await findPdsSpaceAuthority(database, ref.spaceDid)
  const commit = buildCommit(did, ref, space, ops, {
    kept,
    tracked: authority === 'here'
  })
  let target: CommitPdsSpaceWriteParams['space']
  if (space) {
    target = { id: space.id }
  } else {
    // A sync service reads the repo with a MAC, which this key makes.
    await ensurePdsKemKeyLocked(database, did)
    target = {
      uri: ref.toString(),
      authorityDid: ref.spaceDid,
      spaceType: ref.spaceType,
      skey: ref.skey
    }
  }
  const result = await database.commitPdsSpaceWrite({
    did,
    space: target,
    ...(ref.spaceDid === did
      ? {}
      : {
          copyCap: {
            authorityDid: ref.spaceDid,
            maxSpaces: MAX_PDS_FOREIGN_SPACES,
            maxSpacesPerAuthority: MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY
          }
        }),
    ...commit
  })
  if (!result.committed) {
    if (result.reason === 'tooManySpaces') {
      throw new PdsError(
        `The account may have records in ${MAX_PDS_FOREIGN_SPACES} spaces of other authorities, ${MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY} of them of one authority`,
        'TooManySpaces'
      )
    }
    // Every space write holds the repo lock, so the rev cannot have moved.
    throw new Error('Space repo changed during a locked write')
  }
  await deletePdsBlobFilesBestEffort(result.deletedBlobStorageKeys, {
    context: { did, reason: 'dereferenced_pds_space_blob' }
  })
  const { rev } = commit
  return {
    rev,
    notify:
      authority === 'elsewhere' || result.isWriterUnanswered
        ? { spaceId: result.spaceId, rev }
        : null,
    update: result.update
  }
}

// Outside the repo lock: nothing a queue does may hold up the account's writes.
const notifyCommit = async (
  database: Database,
  did: string,
  commit: LockedSpaceCommit | null
): Promise<void> => {
  if (!commit) return
  if (commit.notify) await queuePdsSpaceRepoUpdate({ did, ...commit.notify })
  await queuePdsSpaceUpdate(database, commit.update)
}

/**
 * Applies `writes` to the account's own repo in the space at `ref` as one
 * commit (one `rev`, one set-hash update), under the repo lock, and tells the
 * space's authority when another server hosts it, or its sync services when
 * this one does; in a managed space of another account hosted here a job asks
 * the space's app first. The first commit into another authority's space
 * creates the account's copy of it. A first record there past
 * `MAX_PDS_FOREIGN_SPACES`, or past `MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY`, is
 * `TooManySpaces`. Each write sees the ones before it, so a batch may create and
 * then update a record; a create over an existing record is
 * `RecordAlreadyExists`, an update or delete of a missing one `RecordNotFound`.
 * `authorize` runs once every `put` is resolved, before anything is stored. No
 * write left (an idempotent delete of a missing record): no commit, `rev` null.
 */
export const applySpaceWrites = async (
  database: Database,
  {
    did,
    ref,
    writes,
    validate,
    authorize
  }: {
    did: string
    ref: SpaceRef
    writes: PdsSpaceWriteInput[]
    validate?: boolean
    authorize?: (actions: PdsSpaceWriteAction[]) => void
  }
): Promise<{ rev: string | null; results: PdsSpaceWriteResult[] }> => {
  assertPdsSpaceAuthorityLength(ref)
  const prepared: PreparedSpaceWrite[] = []
  for (const input of writes) {
    prepared.push(await prepareSpaceWrite(did, ref, input, validate))
  }
  const { commit, results } = await withWritableSpaceRepo(
    database,
    did,
    async () => {
      const space = await findWritableSpace(database, did, ref)
      await assertStoredBlobs(database, did, prepared)
      const current = new Map<string, string | null>()
      const ops: PdsSpaceWriteOp[] = []
      const actions: PdsSpaceWriteAction[] = []
      const results: PdsSpaceWriteResult[] = []
      for (const write of prepared) {
        const { collection, rkey, path, record, input } = write
        if (!current.has(path)) {
          const stored = space
            ? await database.getPdsSpaceRecord({
                spaceId: space.id,
                collection,
                rkey
              })
            : null
          current.set(path, stored?.cid ?? null)
        }
        const prev = current.get(path) ?? null
        if (!record) {
          if (!prev) {
            if (input.action === 'delete' && input.ifExists) {
              results.push({ action: 'delete' })
              continue
            }
            throw new PdsSpaceRecordNotFoundError(path)
          }
          actions.push({ action: 'delete', collection })
          ops.push({ collection, rkey, cid: null, prev })
          current.set(path, null)
          results.push({ action: 'delete' })
          continue
        }
        const action =
          input.action === 'put' ? (prev ? 'update' : 'create') : input.action
        if (action === 'create' && prev) {
          throw new PdsError(
            `Record already exists: ${path}`,
            'RecordAlreadyExists'
          )
        }
        if (action === 'update' && !prev) {
          throw new PdsSpaceRecordNotFoundError(path)
        }
        const cid = record.cid.toString()
        actions.push({ action: action as 'create' | 'update', collection })
        ops.push({
          collection,
          rkey,
          cid,
          prev,
          value: record.bytes,
          blobCids: record.blobCids
        })
        current.set(path, cid)
        results.push({
          action: action as 'create' | 'update',
          uri: write.uri,
          cid,
          validationStatus: record.validationStatus
        })
      }
      authorize?.(actions)
      if (ops.length === 0) return { commit: null, results }
      return {
        commit: await commitLocked(database, did, ref, space, ops),
        results
      }
    },
    { ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS }
  )
  await notifyCommit(database, did, commit)
  return { rev: commit?.rev ?? null, results }
}

// The records of `collection` in the space, as the ops that made them.
const listRecordsAsOps = async (
  database: Database,
  spaceId: number,
  collection: string
): Promise<PdsSpaceWriteOp[]> => {
  const ops: PdsSpaceWriteOp[] = []
  let cursor: string | undefined
  do {
    const page = await database.listPdsSpaceRecords({
      spaceId,
      collection,
      cursor,
      limit: 1000,
      excludeValues: true
    })
    for (const { rkey, cid } of page.records) {
      ops.push({ collection, rkey, cid, prev: null })
    }
    cursor = page.cursor
  } while (cursor !== undefined)
  return ops
}

/**
 * Deletes every record of the account's own repo in the space at `ref` in one
 * commit at a new `rev`, with its op log; `authorize` sees a delete per
 * stored collection first. In its own space the records that publish the
 * space's configuration stay and need no grant: they are the server's. With
 * nothing to delete, or no copy of another authority's space, the repo is left
 * as it is (`rev` null).
 */
export const clearSpaceRecords = async (
  database: Database,
  {
    did,
    ref,
    authorize
  }: {
    did: string
    ref: SpaceRef
    authorize?: (actions: PdsSpaceWriteAction[]) => void
  }
): Promise<{ rev: string | null }> => {
  const commit = await withWritableSpaceRepo(
    database,
    did,
    async () => {
      const space = await findWritableSpace(database, did, ref)
      if (!space) return null
      const collections = await database.listPdsSpaceCollections({
        spaceId: space.id
      })
      const keep = ref.spaceDid === did ? PUBLISHED_COLLECTIONS : []
      const cleared = collections.filter((name) => !keep.includes(name))
      authorize?.(
        cleared.map((collection) => ({ action: 'delete', collection }))
      )
      if (cleared.length === 0) return null
      const kept: PdsSpaceWriteOp[] = []
      for (const collection of keep) {
        kept.push(...(await listRecordsAsOps(database, space.id, collection)))
      }
      return commitLocked(database, did, ref, space, [], { kept })
    },
    { ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS }
  )
  await notifyCommit(database, did, commit)
  return { rev: commit?.rev ?? null }
}

// The records that publish a space's configuration to its readers, in the
// authority's own repo in the space: the server's own writes, made in the
// transaction that changes what they show.

const preparePut = async (
  ref: SpaceRef,
  collection: string,
  rkey: string,
  fields: Record<string, unknown>,
  prev: string | null
): Promise<PdsSpaceWriteOp> => {
  const { cid, bytes } = await preparePdsRecordPayload({
    did: ref.spaceDid,
    collection: collection as NsidString,
    rkey,
    record: { $type: collection, ...fields },
    uri: ref
      .recordUri(
        ref.spaceDid,
        collection as NsidString,
        rkey as RecordKeyString
      )
      .toString()
  })
  return { collection, rkey, cid: cid.toString(), prev, value: bytes }
}

const memberRecordKey = (did: string): string => {
  const rkey = pdsSpaceMemberRecordKey(did)
  if (rkey === null) {
    throw new PdsError(`Not a DID a member can have: ${did}`, 'InvalidRequest')
  }
  return rkey
}

/** What the stored records of a space publish, by `{collection}/{rkey}`. */
type Published = (collection: string, rkey: string) => Promise<string | null>

const publishedIn =
  (database: Database, space: PdsSpace | null): Published =>
  async (collection, rkey) =>
    space
      ? ((
          await database.getPdsSpaceRecord({
            spaceId: space.id,
            collection,
            rkey
          })
        )?.cid ?? null)
      : null

const preparePolicyRecord = async (
  ref: SpaceRef,
  policy: string,
  published: Published
): Promise<PdsSpaceWriteOp[]> => {
  const prev = await published(POLICY_COLLECTION, POLICY_RKEY)
  if (isPdsSpacePolicyPublished(policy)) {
    const fields = { policy: JSON.parse(policy) }
    return [await preparePut(ref, POLICY_COLLECTION, POLICY_RKEY, fields, prev)]
  }
  return prev
    ? [{ collection: POLICY_COLLECTION, rkey: POLICY_RKEY, cid: null, prev }]
    : []
}

// One op per change: no two members share a record key (`assertOwnRecordKeys`).
const prepareMemberRecords = async (
  ref: SpaceRef,
  changes: { did: string; access: PdsSpaceMember | null }[],
  published: Published
): Promise<PdsSpaceWriteOp[]> => {
  const ops: PdsSpaceWriteOp[] = []
  for (const { did, access } of changes) {
    const rkey = memberRecordKey(did)
    const prev = await published(MEMBER_COLLECTION, rkey)
    if (access) {
      const fields = { read: access.canRead, write: access.canWrite }
      ops.push(await preparePut(ref, MEMBER_COLLECTION, rkey, fields, prev))
    } else if (prev) {
      ops.push({ collection: MEMBER_COLLECTION, rkey, cid: null, prev })
    }
  }
  return ops
}

const listAllMembers = async (
  database: Database,
  spaceId: number
): Promise<PdsSpaceMember[]> => {
  const members: PdsSpaceMember[] = []
  let page: PdsSpaceMember[]
  do {
    page = await database.listPdsSpaceMembers({
      spaceId,
      cursor: members.at(-1)?.memberDid,
      limit: 1000
    })
    members.push(...page)
  } while (page.length === 1000)
  return members
}

/**
 * Refuses a new member whose DID is another spelling of a member's or of one
 * named with it: the two would share one published record, so taking one off
 * the list would withdraw the other's. Only a DID with a port, such as a
 * localhost `did:web`, has two spellings.
 */
const assertOwnRecordKeys = async (
  database: Database,
  spaceId: number,
  { named, added }: { named: string[]; added: string[] }
): Promise<void> => {
  const hasSpellings = (did: string) => did.split(/:|%3A/).length > 3
  const spelled = added.filter(hasSpellings)
  if (spelled.length === 0) return
  const members = await listAllMembers(database, spaceId)
  const others = new Set(
    [...members.map(({ memberDid }) => memberDid), ...named].filter(
      hasSpellings
    )
  )
  for (const did of spelled) {
    const rkey = memberRecordKey(did)
    for (const other of others) {
      if (other !== did && memberRecordKey(other) === rkey) {
        throw new PdsError(
          `Another member is the same DID, spelled another way: ${did}`,
          'InvalidRequest'
        )
      }
    }
  }
}

/**
 * Creates a space with the account as its authority, and the account's KEM
 * key on first use. A live space at the same ref is `SpaceAlreadyExists`; a
 * deleted one comes back empty, with no members.
 */
export const createPdsSpaceForAccount = async (
  database: Database,
  { did, ref, policy }: { did: string; ref: SpaceRef; policy: unknown }
): Promise<void> => {
  const normalized = normalizePdsSpacePolicy(policy)
  await ensurePdsKemKey(database, did)
  const ops = await preparePolicyRecord(
    ref,
    normalized,
    publishedIn(database, null)
  )
  const { created } = await withWritableSpaceRepo(database, did, () =>
    database.createPdsSpace({
      did,
      uri: ref.toString(),
      authorityDid: ref.spaceDid,
      spaceType: ref.spaceType,
      skey: ref.skey,
      policy: normalized,
      // Nobody is registered for a new space's updates, so none is queued.
      ...(ops.length > 0
        ? { commit: buildCommit(did, ref, null, ops, { tracked: true }) }
        : {})
    })
  )
  if (!created) {
    throw new PdsError('Space already exists', 'SpaceAlreadyExists')
  }
}

type SpaceConfiguration = Pick<
  ConfigurePdsSpaceParams,
  'policy' | 'clearMembers' | 'putMembers' | 'removeMembers'
> & { ops: PdsSpaceWriteOp[] }

/** What a change of a space costs the account that makes it. */
type SpaceChangeCost = {
  points: number
  /**
   * Whether it only takes access away: paid from the budget for that, which is
   * still there when the write points are spent.
   */
  isRemoval: boolean
}

/**
 * Changes an own space's configuration as `plan` reads it from the stored
 * space, publishes it in the same commit, and tells the space's sync services
 * of that commit and of each writer the change removed. What it costs is
 * decided and spent with the repo locked, before `change` makes any record: a
 * call the budget does not cover changes nothing and costs nothing. The answer
 * is the refusal, or what is left. Nothing is stored when `change` answers null.
 */
const configureSpace = async (
  database: Database,
  {
    did,
    ref,
    assertKind = () => {}
  }: { did: string; ref: SpaceRef; assertKind?: (space: PdsSpace) => void },
  plan: (space: PdsSpace) => Promise<{
    cost: SpaceChangeCost
    change: () => Promise<SpaceConfiguration | null>
  }>
): Promise<PdsRateLimitResult> => {
  const run = async () => {
    const space = await requirePdsSpace(database, did, ref)
    assertKind(space)
    const { cost, change } = await plan(space)
    const spend = cost.isRemoval
      ? consumePdsSpaceMemberRemovalRateLimit
      : consumePdsSpaceWriteRateLimit
    const limit = await spend(database, did, cost.points)
    if (!limit.allowed) return { limit, updates: [] }
    const changed = await change()
    if (!changed) return { limit, updates: [] }
    const { ops, ...configuration } = changed
    const result = await database.configurePdsSpace({
      did,
      spaceId: space.id,
      ...configuration,
      nextSpaceRev: nextPdsSpaceRev,
      ...(ops.length > 0
        ? { commit: buildCommit(did, ref, space, ops, { tracked: true }) }
        : {})
    })
    if (!result.configured) throw new PdsSpaceNotFoundError()
    return { limit, updates: result.updates }
  }
  // Asked before the lock too: a call about no such space need not take it.
  assertKind(await requirePdsSpace(database, did, ref))
  const { limit, updates } = await withWritableSpaceRepo(database, did, run, {
    // One change may publish the whole member list.
    ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS
  })
  // Outside the repo lock, as after a commit.
  for (const update of updates) await queuePdsSpaceUpdate(database, update)
  return limit
}

/**
 * Replaces an own space's policy. One of another type starts over: the member
 * list goes, and going back does not bring it back. As on the reference, those
 * who wrote under the old policy stay listed as writers.
 *
 * Costs an update's write points, and one per member when the member list's
 * records appear or go. One that only takes access away is paid for as a
 * removal (`doesPdsSpacePolicyOnlyClose`).
 */
export const updatePdsSpaceForAccount = async (
  database: Database,
  { did, ref, policy }: { did: string; ref: SpaceRef; policy: unknown }
): Promise<PdsRateLimitResult> => {
  const next = normalizePdsSpacePolicy(policy)
  const publish = arePdsSpaceMembersPublished(next)
  return configureSpace(database, { did, ref }, async (space) => {
    const isListChanged = arePdsSpaceMembersPublished(space.policy) !== publish
    const listed = isListChanged
      ? await database.countPdsSpaceMembers({ spaceId: space.id })
      : 0
    return {
      cost: {
        points: PDS_WRITE_POINTS.update + listed,
        isRemoval: doesPdsSpacePolicyOnlyClose(space.policy, next)
      },
      change: async () => {
        const published = publishedIn(database, space)
        const ops = await preparePolicyRecord(ref, next, published)
        if (isListChanged) {
          const members = await listAllMembers(database, space.id)
          ops.push(
            ...(await prepareMemberRecords(
              ref,
              members.map((member) => ({
                did: member.memberDid,
                access: publish ? member : null
              })),
              published
            ))
          )
        }
        return {
          policy: next,
          clearMembers: !isSamePdsSpacePolicyType(space.policy, next),
          ops
        }
      }
    }
  })
}

const assertMemberspace = (space: PdsSpace): void => {
  if (!isPdsMemberspace(space.policy)) {
    throw new PdsError(
      'Space is not governed by the memberspace policy',
      'PolicyMismatch'
    )
  }
}

/** Refuses an own space that has no member list, or that is not there. */
export const requirePdsMemberspace = async (
  database: Database,
  did: string,
  ref: SpaceRef
): Promise<PdsSpace> => {
  const space = await requirePdsSpace(database, did, ref)
  assertMemberspace(space)
  return space
}

// Whether `access` lets a member do something `stored` does not.
const isMoreAccess = (access: PdsSpaceMember, stored: PdsSpaceMember | null) =>
  (access.canRead && !stored?.canRead) || (access.canWrite && !stored?.canWrite)

/**
 * Adds members to an own memberspace or changes what they may do; a DID named
 * twice takes its last entry. One without write access is taken out of the
 * space's writers. A list past `MAX_PDS_SPACE_MEMBERS` is `TooManyMembers`.
 *
 * An entry that is on the list as it is changes, publishes and costs nothing,
 * and the others an update's write points each. A call that gives nobody more
 * than they have is paid for as a removal, 1 at least.
 */
export const putPdsSpaceMembersForAccount = async (
  database: Database,
  {
    did,
    ref,
    members
  }: { did: string; ref: SpaceRef; members: PdsSpaceMember[] }
): Promise<PdsRateLimitResult> => {
  const byDid = new Map(members.map((member) => [member.memberDid, member]))
  for (const memberDid of byDid.keys()) memberRecordKey(memberDid)
  return configureSpace(
    database,
    { did, ref, assertKind: assertMemberspace },
    async (space) => {
      const added: string[] = []
      const changed: PdsSpaceMember[] = []
      let isRemoval = true
      for (const [memberDid, access] of byDid) {
        const stored = await database.getPdsSpaceMember({
          spaceId: space.id,
          memberDid
        })
        if (!stored) added.push(memberDid)
        if (isMoreAccess(access, stored)) isRemoval = false
        else if (stored && !isMoreAccess(stored, access)) continue
        changed.push(access)
      }
      return {
        cost: {
          points: isRemoval
            ? Math.max(1, changed.length)
            : PDS_WRITE_POINTS.update * changed.length,
          isRemoval
        },
        change: async () => {
          if (changed.length === 0) return null
          if (
            added.length > 0 &&
            (await database.countPdsSpaceMembers({ spaceId: space.id })) +
              added.length >
              MAX_PDS_SPACE_MEMBERS
          ) {
            throw new PdsError(
              `A space may have ${MAX_PDS_SPACE_MEMBERS} members`,
              'TooManyMembers'
            )
          }
          await assertOwnRecordKeys(database, space.id, {
            named: [...byDid.keys()],
            added
          })
          return {
            putMembers: changed,
            ops: arePdsSpaceMembersPublished(space.policy)
              ? await prepareMemberRecords(
                  ref,
                  changed.map((access) => ({ did: access.memberDid, access })),
                  publishedIn(database, space)
                )
              : []
          }
        }
      }
    }
  )
}

/**
 * Takes accounts off an own memberspace's list, and out of its writers. One
 * that is not on it is ignored. Paid for as a removal, 1 at least.
 */
export const removePdsSpaceMembersForAccount = async (
  database: Database,
  { did, ref, dids }: { did: string; ref: SpaceRef; dids: string[] }
): Promise<PdsRateLimitResult> =>
  configureSpace(
    database,
    { did, ref, assertKind: assertMemberspace },
    async (space) => {
      const removed: string[] = []
      for (const memberDid of new Set(dids)) {
        if (
          await database.getPdsSpaceMember({ spaceId: space.id, memberDid })
        ) {
          removed.push(memberDid)
        }
      }
      return {
        cost: { points: Math.max(1, removed.length), isRemoval: true },
        change: async () =>
          removed.length > 0
            ? {
                removeMembers: removed,
                ops: await prepareMemberRecords(
                  ref,
                  removed.map((memberDid) => ({
                    did: memberDid,
                    access: null
                  })),
                  publishedIn(database, space)
                )
              }
            : null
      }
    }
  )

/**
 * Deletes an own space: its records, ops, blob references and the blob files
 * no other record names; the row stays as a tombstone. Every service
 * registered for its updates is told. Deleting a deleted space does nothing;
 * one that never existed is `SpaceNotFound`.
 */
export const deletePdsSpaceForAccount = async (
  database: Database,
  { did, ref }: { did: string; ref: SpaceRef }
): Promise<void> => {
  const { blobStorageKeys, notices } = await withWritableSpaceRepo(
    database,
    did,
    async () => {
      const space = await database.getPdsSpace({ did, uri: ref.toString() })
      if (!space) throw new PdsSpaceNotFoundError()
      // Changes nothing for one deleted already.
      return database.deletePdsSpace({ did, uri: ref.toString() })
    },
    { ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS }
  )
  // Before the notices, which are sent here and now when there is no queue: the
  // blob rows are gone, so nothing else would find these files.
  await deletePdsBlobFilesBestEffort(blobStorageKeys, {
    context: { did, reason: 'deleted_pds_space' }
  })
  await queuePdsSpaceNotices(notices)
}
