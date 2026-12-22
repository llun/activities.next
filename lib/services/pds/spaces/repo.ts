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
  PdsBlob,
  PdsSpace,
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
  MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY
} from '@/lib/services/pds/constants'
import { PdsError, PdsValidationError } from '@/lib/services/pds/errors'
import {
  type PdsValidationStatus,
  validatePdsRecord
} from '@/lib/services/pds/lexicons'
import { withPdsRepoLock } from '@/lib/services/pds/lock'
import { refusePdsWriteWhileMoving } from '@/lib/services/pds/moveGuard'
import { preparePdsRecordPayload } from '@/lib/services/pds/prepare'
import { assertPdsRepoAvailable } from '@/lib/services/pds/reads'

import { ensurePdsKemKey, ensurePdsKemKeyLocked } from './kem'
import { findPdsSpaceAuthority, queuePdsSpaceRepoUpdate } from './notify'
import {
  assertNotPdsSpacePolicyRecord,
  mayWritePdsSpace,
  normalizePdsSpacePolicy
} from './policy'
import { PdsSpaceNotFoundError, assertPdsSpaceAuthorityLength } from './ref'
import { queuePdsSpaceNotices, queuePdsSpaceUpdate } from './syncers'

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

/** The `spaceRev` after a space's current one; TIDs always move forward. */
export const nextPdsSpaceRev = (current: string | null): string =>
  TID.nextStr(current ?? undefined)

type LockedSpaceCommit = {
  rev: string
  /** The commit another server's authority is to hear of. */
  notify: { spaceId: number; rev: string } | null
  /** What the space's sync services are to hear, when it is hosted here. */
  update: PdsSpaceUpdate | null
}

const commitLocked = async (
  database: Database,
  did: string,
  ref: SpaceRef,
  space: PdsSpace | null,
  ops: PdsSpaceWriteOp[],
  { clear = false }: { clear?: boolean } = {}
): Promise<LockedSpaceCommit> => {
  const commit = RepoCommit.fromState(clear ? null : (space?.setHash ?? null))
  for (const op of ops) {
    commit.applyOp({
      collection: op.collection as NsidString,
      rkey: op.rkey as RecordKeyString,
      cid: op.cid ? parseCborCid(op.cid) : null,
      prev: op.prev ? parseCborCid(op.prev) : null
    })
  }
  const rev = TID.nextStr(space?.rev ?? undefined)
  const authority =
    ref.spaceDid === did
      ? 'here'
      : await findPdsSpaceAuthority(database, ref.spaceDid)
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
    expectedRev: space?.rev ?? null,
    rev,
    setHash: commit.setHash.state(),
    ops,
    clear,
    // This server is the authority's host too, so it tracks the write itself.
    ...(authority === 'here'
      ? {
          writer: {
            data: commit.setHash.digest(),
            nextSpaceRev: nextPdsSpaceRev,
            mayWrite: mayWritePdsSpace({
              authorityDid: ref.spaceDid,
              writerDid: did
            })
          }
        }
      : {})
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
  return {
    rev,
    notify: authority === 'elsewhere' ? { spaceId: result.spaceId, rev } : null,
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
 * this one does. The first commit into another authority's space creates the
 * account's copy of it. A first record there past `MAX_PDS_FOREIGN_SPACES`, or
 * past `MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY`, is `TooManySpaces`. Each write
 * sees the ones before it, so a batch may create and then update a record; a
 * create over an existing record is `RecordAlreadyExists`, an update or delete
 * of a missing one `RecordNotFound`.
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

/**
 * Deletes every record of the account's own repo in the space at `ref` in one
 * commit at a new `rev`, with its op log; `authorize` sees a delete per
 * stored collection first. An empty repo, or no copy of another authority's
 * space, is left as it is (`rev` null).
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
      authorize?.(
        collections.map((collection) => ({ action: 'delete', collection }))
      )
      if (collections.length === 0) return null
      return commitLocked(database, did, ref, space, [], { clear: true })
    },
    { ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS }
  )
  await notifyCommit(database, did, commit)
  return { rev: commit?.rev ?? null }
}

/**
 * Creates a space with the account as its authority, and the account's KEM
 * key on first use. A live space at the same ref is `SpaceAlreadyExists`; a
 * deleted one comes back empty.
 */
export const createPdsSpaceForAccount = async (
  database: Database,
  { did, ref, policy }: { did: string; ref: SpaceRef; policy: unknown }
): Promise<void> => {
  const normalized = normalizePdsSpacePolicy(policy)
  await ensurePdsKemKey(database, did)
  const { created } = await withWritableSpaceRepo(database, did, () =>
    database.createPdsSpace({
      did,
      uri: ref.toString(),
      authorityDid: ref.spaceDid,
      spaceType: ref.spaceType,
      skey: ref.skey,
      policy: normalized
    })
  )
  if (!created) {
    throw new PdsError('Space already exists', 'SpaceAlreadyExists')
  }
}

/** Replaces an own space's policy (personalspace only). */
export const updatePdsSpaceForAccount = async (
  database: Database,
  { did, ref, policy }: { did: string; ref: SpaceRef; policy: unknown }
): Promise<void> => {
  const normalized = normalizePdsSpacePolicy(policy)
  const updated = await withWritableSpaceRepo(database, did, async () => {
    await requirePdsSpace(database, did, ref)
    return database.updatePdsSpacePolicy({
      did,
      uri: ref.toString(),
      policy: normalized
    })
  })
  if (!updated) throw new PdsSpaceNotFoundError()
}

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
