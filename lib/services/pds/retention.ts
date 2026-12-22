import type { Database } from '@/lib/database/types'
import { deterministicTid } from '@/lib/services/bluesky/tid'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  PDS_BLOB_REPO_LOCK_TTL_MS,
  deletePdsBlobFilesBestEffort
} from './blobStorage'
import {
  PDS_EVENT_RETENTION_MS,
  PDS_SPACE_NOTICE_WINDOW_MS,
  PDS_STAGED_BLOB_TTL_MS
} from './constants'
import { withPdsRepoLock } from './lock'

// Kept separate from `events.ts` so CommonJS callers (e.g. `actorDeletion.ts`
// loaded via `scripts/run.cjs` or CJS tests) can import it without pulling in
// ESM-only `@atproto/*` packages.

/**
 * Prunes `pds_events` rows older than the retention window (default 7 days).
 */
export const pruneExpiredPdsEvents = async (
  database: Database,
  {
    now = new Date(),
    retentionMs = PDS_EVENT_RETENTION_MS
  }: { now?: Date | number; retentionMs?: number } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  const cutoff = new Date(nowMs - retentionMs)
  return database.deletePdsEventsBefore({ before: cutoff })
}

/**
 * Prunes atproto Spaces op log rows older than the retention window (default
 * 7 days). A syncer that missed them heals from the space repo's set hash.
 */
export const pruneExpiredPdsSpaceOps = async (
  database: Database,
  {
    now = new Date(),
    retentionMs = PDS_EVENT_RETENTION_MS
  }: { now?: Date | number; retentionMs?: number } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  return database.deletePdsSpaceRecordOpsBefore({
    before: new Date(nowMs - retentionMs)
  })
}

/**
 * Deletes revoked atproto Spaces credentials past their expiry (the credential
 * itself is refused as expired from then on) and the notification
 * registrations nothing is owed to: lapsed for longer than the notice window
 * with no notice pending, or with a notice whose delivery window has closed.
 */
export const pruneExpiredPdsSpaceSharing = async (
  database: Database,
  { now = new Date() }: { now?: Date | number } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  const credentials = await database.deleteExpiredPdsSpaceRevokedCredentials({
    before: nowMs
  })
  const registrations = await database.deleteExpiredPdsSpaceNotifyRegistrations(
    {
      lapsedBefore: nowMs - PDS_SPACE_NOTICE_WINDOW_MS,
      noticeBefore: nowMs
    }
  )
  return credentials + registrations
}

/**
 * Deletes up to `limit` of the accounts' copies of other authorities' spaces
 * that have held no record for the op log's retention window: their ops are
 * pruned by then, and no notice of their last write is still being sent. Each
 * account's go under its repo lock, the one a commit into the copy takes; the
 * delete re-checks that they are empty.
 */
export const pruneEmptyPdsSpaceCopies = async (
  database: Database,
  {
    now = new Date(),
    retentionMs = PDS_EVENT_RETENTION_MS,
    limit = 1_000
  }: { now?: Date | number; retentionMs?: number; limit?: number } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  // A copy's rev is the time of its last commit, to the millisecond here.
  const before = deterministicTid(nowMs - retentionMs, '')
  const byDid = new Map<string, number[]>()
  for (const { did, spaceId } of await database.listEmptyPdsSpaceCopies({
    before,
    limit
  })) {
    byDid.set(did, [...(byDid.get(did) ?? []), spaceId])
  }
  let deleted = 0
  for (const [did, spaceIds] of byDid) {
    try {
      deleted += await withPdsRepoLock(database, did, () =>
        database.deleteEmptyPdsSpaceCopies({ did, spaceIds, before })
      )
    } catch (error) {
      // One account's failure (a held lock) must not stop the others'.
      logger.error({
        message: 'Could not delete empty copies of PDS spaces',
        did,
        err: toLoggableError(error)
      })
    }
  }
  return deleted
}

/** Deletes app sessions whose refresh token has expired. */
export const pruneExpiredPdsSessions = (
  database: Database,
  { now = new Date() }: { now?: Date | number } = {}
): Promise<number> => database.deleteExpiredPdsSessions({ before: now })

/**
 * Deletes expired OAuth authorization requests (a PAR that was never
 * consented to or exchanged) and OAuth sessions past their maximum lifetime
 * or whose refresh token has lapsed.
 */
export const pruneExpiredPdsOAuth = async (
  database: Database,
  { now = new Date() }: { now?: Date | number } = {}
): Promise<number> => {
  const requests = await database.deleteExpiredPdsOAuthRequests({ before: now })
  const sessions = await database.deleteExpiredPdsOAuthSessions({ before: now })
  return requests + sessions
}

/**
 * Removes the tombstone rows a deleted hosted account keeps until the event
 * window has passed: `pds_repos` rows with status `deleted` whose `updatedAt`
 * is older than the retention window, along with their remaining events and
 * any content a delete that failed partway left behind.
 *
 * A completed delete already removed the content and blob files. After one
 * that failed past the status flip, this is the safety net: the blob files of
 * the rows still here are deleted best effort, never blocking the row removal.
 */
export const pruneDeletedPdsRepos = async (
  database: Database,
  {
    now = new Date(),
    retentionMs = PDS_EVENT_RETENTION_MS
  }: { now?: Date | number; retentionMs?: number } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  const cutoff = new Date(nowMs - retentionMs)
  const dids = await database.listDeletedPdsReposBefore({ before: cutoff })
  for (const did of dids) {
    const { blobStorageKeys } = await database.deletePdsRepoData({ did })
    await deletePdsBlobFilesBestEffort(blobStorageKeys, {
      context: { did, reason: 'expired_pds_tombstone' }
    })
  }
  return dids.length
}

/**
 * Deletes uploaded blobs no record references once they are older than a day
 * (an app uploads, then posts within minutes), with their stored files, in
 * batches. Each account's deletes run under its repo lock, the one commits
 * take, and the delete re-checks that nothing references the row, so a blob a
 * commit just started using is never removed.
 */
export const pruneStagedPdsBlobs = async (
  database: Database,
  {
    now = new Date(),
    maxAgeMs = PDS_STAGED_BLOB_TTL_MS,
    batchSize = 100,
    maxBatches = 10
  }: {
    now?: Date | number
    maxAgeMs?: number
    batchSize?: number
    maxBatches?: number
  } = {}
): Promise<number> => {
  const nowMs = now instanceof Date ? now.getTime() : now
  const before = new Date(nowMs - maxAgeMs)
  let deleted = 0
  // Accounts whose clean-up failed in this run, left out of later listings so
  // one stuck account cannot hide every other one behind its rows.
  const failedDids: string[] = []
  for (let batch = 0; batch < maxBatches; batch++) {
    const stale = await database.listStalePdsBlobs({
      before,
      limit: batchSize,
      excludeDids: failedDids
    })
    const byDid = new Map<string, typeof stale>()
    for (const blob of stale) {
      byDid.set(blob.did, [...(byDid.get(blob.did) ?? []), blob])
    }
    for (const [did, blobs] of byDid) {
      try {
        const storageKeys = await withPdsRepoLock(
          database,
          did,
          async () => {
            const keys: string[] = []
            for (const { cid, storageKey } of blobs) {
              // Re-checked in the delete: a commit may have referenced the
              // blob, or a re-upload restarted its clock, since the listing.
              if (
                await database.deletePdsBlob({
                  did,
                  cid,
                  storageKey,
                  onlyUnreferenced: true,
                  createdBefore: before
                })
              ) {
                keys.push(storageKey)
              }
            }
            return keys
          },
          { ttlMs: PDS_BLOB_REPO_LOCK_TTL_MS }
        )
        deleted += storageKeys.length
        await deletePdsBlobFilesBestEffort(storageKeys, {
          context: { did, reason: 'expired_staged_pds_blob' }
        })
      } catch (error) {
        // One account's failure (a held lock) must not stop the others'.
        failedDids.push(did)
        logger.error({
          message: 'Could not delete unused PDS blob uploads',
          did,
          err: toLoggableError(error)
        })
      }
    }
    if (stale.length < batchSize) break
  }
  return deleted
}
