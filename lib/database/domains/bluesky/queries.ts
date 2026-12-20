import { type Selectable, sql } from 'kysely'
import crypto from 'node:crypto'

import {
  getActorCounters,
  setActorCounters
} from '@/lib/database/domains/actor/counters'
import { createActor, updateActor } from '@/lib/database/domains/actor/writes'
import type {
  AddBlueskyPostVersionsParams,
  BlueskyCrosspost,
  BlueskyCrosspostState,
  BlueskyFollow,
  BlueskyInteraction,
  BlueskyInteractionKind,
  BlueskyPostEditState,
  BlueskyRecord,
  SetBlueskyPostQuoteParams,
  UpsertBlueskyActorParams,
  UpsertBlueskyPostParams
} from '@/lib/database/domains/bluesky/types'
import { blueskyOwnerIdOf } from '@/lib/database/domains/blueskyAccount/owner'
import { getAttachments } from '@/lib/database/domains/media/queries'
import { createAttachment } from '@/lib/database/domains/media/writes'
import { getPdsRecord } from '@/lib/database/domains/pds/queries'
import { createQueueJob } from '@/lib/database/domains/queueJob/queries'
import type { CreateQueueJobParams } from '@/lib/database/domains/queueJob/types'
import { indexActorSearchDocument } from '@/lib/database/domains/search/accounts'
import { indexStatusSearchDocument } from '@/lib/database/domains/search/statuses'
import type { StatusHydration } from '@/lib/database/domains/status/types'
import { createNoteWithResult } from '@/lib/database/domains/status/writes'
import { type Db, inTransaction, isInTransaction } from '@/lib/database/kysely'
import { setCounterValue } from '@/lib/database/kysely/counter'
import type {
  BlueskyCrossposts,
  BlueskyInteractions,
  BlueskyRecords
} from '@/lib/database/kysely/db'
import {
  acquirePostgresAdvisoryXactLock,
  forUpdate,
  timestampValue
} from '@/lib/database/kysely/dialect'
import { selectInChunks } from '@/lib/database/kysely/inList'
import { CounterKey } from '@/lib/database/utils/counter'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import {
  blueskyActorId,
  blueskyPostId,
  parseAtUri
} from '@/lib/services/bluesky/records'
import { Timeline } from '@/lib/services/timelines/types'
import { StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { BLUESKY_DOMAIN, BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import type { BlueskyLabel } from '@/lib/utils/blueskyLabels'

const BLUESKY_NETWORK = 'bluesky'

// A 'pending' or 'posting' cross-post row older than this has no job left to
// finish it: either the queue dead-lettered the job after its retries or the
// worker crashed mid-attempt. The owner's Retry treats such a row as stuck,
// and hydration reports it as failed so the post menu offers that Retry.
export const STALE_CROSSPOST_MS = 30 * 60 * 1000
export const STALE_CROSSPOST_ERROR = 'Bluesky did not answer. Try again.'

// Frees `handle` from any other Bluesky actor row (the handle moved to another
// DID), the way updateRemoteActorHandle displaces a stale remote row, so the
// actors_username_domain_unique index does not refuse the write.
const releaseHandle = async (trx: Db, actorId: string, handle: string) => {
  const holders = await trx
    .selectFrom('actors')
    .select('id')
    .where(sql`lower(${sql.ref('username')})`, '=', handle)
    .where('domain', '=', BLUESKY_DOMAIN)
    .where('network', '=', BLUESKY_NETWORK)
    .where('id', '!=', actorId)
    .execute()
  for (const holder of holders) {
    if (!holder.id) continue
    // The row's own DID, which no other row can hold: the username an
    // unverified handle gets.
    await trx
      .updateTable('actors')
      .set({
        username: holder.id.slice(BLUESKY_PROFILE_PREFIX.length),
        updatedAt: new Date()
      })
      .where('id', '=', holder.id)
      .execute()
    await indexActorSearchDocument(trx, { id: holder.id })
  }
}

// Whether a stored row already holds every given value (undefined keeps a
// value, so it matches anything).
const isActorUnchanged = async (
  trx: Db,
  actorId: string,
  row: {
    username: string | null
    name: string | null
    summary: string | null
    settings: unknown
  },
  params: UpsertBlueskyActorParams & { handle: string }
) => {
  const settings =
    getCompatibleJSON<{ iconUrl?: string; headerImageUrl?: string }>(
      row.settings as string
    ) ?? {}
  const same = (given: string | null | undefined, stored?: string | null) =>
    given === undefined || (given ?? '') === (stored ?? '')
  if (
    row.username !== params.handle ||
    !same(params.name, row.name) ||
    !same(params.summary, row.summary) ||
    !same(params.iconUrl, settings.iconUrl) ||
    !same(params.headerImageUrl, settings.headerImageUrl)
  ) {
    return false
  }
  const counters = await getActorCounters(trx, actorId)
  const sameCount = (given: number | null | undefined, stored: number) =>
    given == null || given === stored
  return (
    sameCount(params.followersCount, counters.followersCount) &&
    sameCount(params.followingCount, counters.followingCount) &&
    sameCount(params.postsCount, counters.statusCount)
  )
}

/**
 * Creates or refreshes a Bluesky actor row. A concurrent creator of the same
 * row (or one taking the same handle) can win between the read and the
 * insert; the write is then run again against the row it left.
 */
export const upsertBlueskyActor = async (
  db: Db,
  params: UpsertBlueskyActorParams
): Promise<string | null> => {
  try {
    return await writeBlueskyActor(db, params)
  } catch (error) {
    // Inside a caller's transaction PostgreSQL aborted it: the caller's error.
    if (!isUniqueConstraintError(error) || isInTransaction(db)) throw error
    return writeBlueskyActor(db, params)
  }
}

const writeBlueskyActor = async (
  db: Db,
  {
    did,
    handle: rawHandle,
    name,
    summary,
    iconUrl,
    headerImageUrl,
    followersCount,
    followingCount,
    postsCount
  }: UpsertBlueskyActorParams
): Promise<string | null> => {
  const actorId = blueskyActorId(did)
  const handle = rawHandle.toLowerCase()
  const written = await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select(['network', 'username', 'name', 'summary', 'settings'])
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (row && row.network !== BLUESKY_NETWORK) return false
    // Every post of an author passes through here: an unchanged row is not
    // rewritten, re-indexed or given a new updatedAt (which also dates the
    // last full profile refresh).
    if (
      row &&
      (await isActorUnchanged(trx, actorId, row, {
        did,
        handle,
        name,
        summary,
        iconUrl,
        headerImageUrl,
        followersCount,
        followingCount,
        postsCount
      }))
    ) {
      return true
    }
    if (row?.username !== handle) await releaseHandle(trx, actorId, handle)

    if (!row) {
      await createActor(trx, {
        actorId,
        username: handle,
        domain: BLUESKY_DOMAIN,
        name: name ?? undefined,
        summary: summary ?? undefined,
        iconUrl: iconUrl ?? undefined,
        headerImageUrl: headerImageUrl ?? undefined,
        // A Bluesky account has no ActivityPub inbox, followers collection or
        // key. Empty strings are what legacy remote rows already hold for
        // missing values, and delivery and signature checks refuse
        // https://bsky.app/profile/… ids before reading them.
        inboxUrl: '',
        sharedInboxUrl: '',
        followersUrl: '',
        // Anyone can follow a Bluesky account; without this, Mastodon clients
        // read the default (locked) and show "request to follow".
        manuallyApprovesFollowers: false,
        publicKey: '',
        createdAt: Date.now()
      })
      await trx
        .updateTable('actors')
        .set({ network: BLUESKY_NETWORK })
        .where('id', '=', actorId)
        .execute()
    } else {
      if (row.username !== handle) {
        await trx
          .updateTable('actors')
          .set({ username: handle, updatedAt: new Date() })
          .where('id', '=', actorId)
          .execute()
      }
      // updateActor re-indexes the search document, new handle included.
      await updateActor(trx, {
        actorId,
        // undefined keeps the stored value; null clears it.
        ...(name !== undefined ? { name: name ?? '' } : null),
        ...(summary !== undefined ? { summary: summary ?? '' } : null),
        iconUrl,
        headerImageUrl
      })
    }

    if (
      followersCount != null ||
      followingCount != null ||
      postsCount != null
    ) {
      await setActorCounters(trx, {
        actorId,
        followersCount,
        followingCount,
        statusCount: postsCount
      })
    }
    return true
  })
  return written ? actorId : null
}

// createNoteWithResult recovers a duplicate insert by reading the winner, but
// inside this transaction that read would run after PostgreSQL aborted it. It
// finds none here, so the unique violation reaches upsertBlueskyPost's own
// recovery, after the transaction.
const NO_DUPLICATE_RECOVERY: StatusHydration = {
  getStatus: async () => null,
  getStatusesByIds: async () => [],
  hydrateStatusRow: async () => null
}

// Serializes storing and removing one URI on PostgreSQL, where under read
// committed a store that checked for a tombstone could otherwise insert the
// copy just after a removal deleted it. Both take this transaction-scoped
// advisory lock on the URI first; SQLite runs one writer at a time already.
export const lockBlueskyRecord = (trx: Db, uri: string) =>
  acquirePostgresAdvisoryXactLock(
    trx,
    crypto
      .createHash('sha256')
      .update(`bluesky-record:${uri}`)
      .digest()
      .readBigInt64BE()
  )

// Labels change without an edit (a moderator adds one later), so every upsert
// of a stored post refreshes them; the WHERE keeps an unchanged value off the
// row. An empty array is stored as '[]', not NULL, so a post with no labels is
// distinguishable from one stored before the column existed.
const updateBlueskyPostLabels = async (
  db: Db,
  { statusId, labels }: { statusId: string; labels: BlueskyLabel[] }
) => {
  const value = JSON.stringify(labels)
  await db
    .updateTable('statuses')
    .set({ blueskyLabels: value })
    .where('id', '=', statusId)
    .where((eb) =>
      eb.or([eb('blueskyLabels', 'is', null), eb('blueskyLabels', '<>', value)])
    )
    .execute()
}

// Rewrites a stored post in place from a newer version of its record (an app
// rewrote it): its text, media, content warning and cid, and appends the
// previous version to `status_history` so the post reads as edited. Under the
// URI's lock it writes only a version that is the record a repo hosted here
// holds now, or (for any other post) a view whose `editedAt` is newer than the
// stored version's time (`statuses.updatedAt`: its `editedAt`, else its
// createdAt), and never the version already stored. Both are checked inside
// the lock, so two concurrent syncs write one revision and an older view
// never overwrites a newer one. Nothing is written when the copy was removed
// meanwhile, so it never stores one.
// shortcut: the reply and createdAt stay as first stored, add them if an app
// ever rewrites those.
const refreshBlueskyPost = async (
  db: Db,
  {
    uri,
    cid,
    text,
    attachments,
    sensitive,
    editedAt,
    refresh
  }: Pick<
    UpsertBlueskyPostParams,
    | 'uri'
    | 'cid'
    | 'text'
    | 'attachments'
    | 'sensitive'
    | 'editedAt'
    | 'refresh'
  >
) => {
  const searchStatus = await inTransaction(db, async (trx) => {
    await lockBlueskyRecord(trx, uri)
    if (await isBlueskyRecordTombstoned(trx, { uri })) return null
    const at = parseAtUri(uri)
    const record = at ? await getPdsRecord(trx, at) : null
    const row = await trx
      .selectFrom('bluesky_records')
      .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
      .select([
        'statuses.id',
        'statuses.actorId',
        'statuses.type',
        'statuses.content',
        'statuses.createdAt',
        'statuses.updatedAt',
        'bluesky_records.cid'
      ])
      .where('bluesky_records.uri', '=', uri)
      .executeTakeFirst()
    // A row with no author is not a stored copy this server wrote, and a
    // concurrent refresh may have stored this version already.
    if (!row?.actorId || row.cid === cid) return null
    // A hosted post keeps today's rule: only the record the repo holds now.
    // Any other post is rewritten only by a newer edit; a view without one
    // never rewrites it.
    if (record) {
      if (!refresh || record.cid !== cid) return null
    } else {
      if (
        editedAt === undefined ||
        (row.updatedAt && editedAt <= getCompatibleTime(row.updatedAt))
      ) {
        return null
      }
    }
    const { id, actorId } = row
    const createdAt = row.createdAt ?? Date.now()
    // A hosted post's edit time is when this server noticed it; any other
    // post's is the AppView's `editedAt`.
    const editTime = record ? Date.now() : (editedAt as number)
    const previousContent = getCompatibleJSON<Record<string, unknown>>(
      row.content ?? {}
    )
    const content = JSON.stringify({
      ...previousContent,
      text,
      sensitive
    })
    await trx
      .insertInto('status_history')
      .values({
        statusId: id,
        // The exact previousData shape updateNote writes.
        data: JSON.stringify({
          text:
            typeof previousContent.text === 'string'
              ? previousContent.text
              : '',
          summary:
            typeof previousContent.summary === 'string'
              ? previousContent.summary
              : null,
          sensitive: previousContent.sensitive === true,
          attachments: await getAttachments(trx, { statusId: id }),
          pollOptions: null
        }),
        createdAt: new Date(createdAt),
        updatedAt: new Date(editTime)
      })
      .execute()
    await trx
      .updateTable('statuses')
      .set({ content, updatedAt: new Date(editTime) })
      .where('id', '=', id)
      .execute()
    await trx
      .updateTable('bluesky_records')
      .set({ cid })
      .where('uri', '=', uri)
      .execute()
    await trx.deleteFrom('attachments').where('statusId', '=', id).execute()
    for (const [index, attachment] of attachments.entries()) {
      await createAttachment(trx, {
        actorId,
        statusId: id,
        mediaType: attachment.mediaType,
        url: attachment.url,
        thumbnailUrl: attachment.thumbnailUrl ?? null,
        width: attachment.width,
        height: attachment.height,
        name: attachment.description,
        createdAt: createdAt + index
      })
    }
    return {
      id,
      actorId,
      type: row.type ?? StatusType.enum.Note,
      content,
      createdAt
    }
  })
  if (searchStatus) {
    await indexStatusSearchDocument(db, { status: searchStatus })
  }
}

// Fills the edit history of a post first stored already edited, from the
// AppView's earlier versions of it (lib/services/bluesky/postVersions.ts).
// Each row is the shape refreshBlueskyPost writes: the version's content,
// superseded at the next version's editedAt. Under the URI's lock, it writes
// only while the post is still stored under `cid` (a later refresh keeps its
// own history) and has no history yet, so a repeated job writes nothing. A
// Bluesky edit cannot change the images, so each version keeps the stored
// ones with its own alt text; when they do not line up, the version's media
// is left unknown.
const addBlueskyPostVersions = async (
  db: Db,
  { uri, cid, versions }: AddBlueskyPostVersionsParams
): Promise<number> => {
  if (versions.length === 0) return 0
  return inTransaction(db, async (trx) => {
    await lockBlueskyRecord(trx, uri)
    if (await isBlueskyRecordTombstoned(trx, { uri })) return 0
    const row = await trx
      .selectFrom('bluesky_records')
      .innerJoin('statuses', 'statuses.id', 'bluesky_records.statusId')
      .select([
        'statuses.id',
        'statuses.actorId',
        'statuses.content',
        'statuses.createdAt',
        'statuses.updatedAt',
        'bluesky_records.cid'
      ])
      .where('bluesky_records.uri', '=', uri)
      .executeTakeFirst()
    if (!row?.actorId || row.cid !== cid) return 0
    const history = await trx
      .selectFrom('status_history')
      .select('id')
      .where('statusId', '=', row.id)
      .limit(1)
      .executeTakeFirst()
    if (history) return 0
    const content = getCompatibleJSON<Record<string, unknown>>(
      row.content ?? {}
    )
    const summary = typeof content.summary === 'string' ? content.summary : null
    const attachments = await getAttachments(trx, { statusId: row.id })
    const createdAt = row.createdAt ?? Date.now()
    // The newest earlier version was replaced by the stored one, at the time
    // the status records as its edit; none is dated after it.
    const editedAt = getCompatibleTime(row.updatedAt ?? createdAt)
    for (const [index, version] of versions.entries()) {
      const descriptions = version.descriptions
      const supersededAt =
        index === versions.length - 1
          ? editedAt
          : Math.min(version.supersededAt, editedAt)
      await trx
        .insertInto('status_history')
        .values({
          statusId: row.id,
          data: JSON.stringify({
            text: version.text,
            summary,
            sensitive: version.sensitive,
            ...(descriptions && descriptions.length === attachments.length
              ? {
                  attachments: attachments.map((attachment, index) => ({
                    ...attachment,
                    name: descriptions[index]
                  }))
                }
              : null),
            pollOptions: null
          }),
          createdAt: new Date(createdAt),
          updatedAt: new Date(supersededAt)
        })
        .execute()
    }
    return versions.length
  })
}

const BLUESKY_RECORD_SEEN_REFRESH_MS = 24 * 60 * 60 * 1000

export const upsertBlueskyPost = async (
  db: Db,
  {
    uri,
    cid,
    did,
    rkey,
    actorId,
    text,
    createdAt,
    replyToStatusId,
    attachments,
    sensitive = false,
    labels,
    editedAt,
    addressedTo,
    refresh = false
  }: UpsertBlueskyPostParams
): Promise<{ statusId: string; created: boolean } | null> => {
  // The copy was removed with its fediverse post or by its owner here: a
  // stale AppView answer must not bring it back (nativeCopies.ts).
  if (await isBlueskyRecordTombstoned(db, { uri })) return null
  const stored = await getBlueskyRecordByUri(db, { uri })
  if (stored) {
    const status = await db
      .selectFrom('statuses')
      .select('id')
      .where('id', '=', stored.statusId)
      .executeTakeFirst()
    if (status) {
      if (stored.cid !== cid && (refresh || editedAt !== undefined)) {
        await refreshBlueskyPost(db, {
          uri,
          cid,
          text,
          attachments,
          sensitive,
          editedAt,
          refresh
        })
      }
      // The record's createdAt is when the post was last stored or met again
      // (a Home, profile, notification or thread load that stores it): the
      // prune keeps a post seen
      // within its retention. Moved at most once a day, to spare writes.
      if (stored.createdAt < Date.now() - BLUESKY_RECORD_SEEN_REFRESH_MS) {
        await db
          .updateTable('bluesky_records')
          .set({ createdAt: new Date() })
          .where('statusId', '=', stored.statusId)
          .execute()
      }
      // Labels change without an edit, and a declined rewrite must not keep
      // the old ones: refresh them on every upsert that carries them.
      if (labels !== undefined) {
        await updateBlueskyPostLabels(db, { statusId: stored.statusId, labels })
      }
      return { statusId: stored.statusId, created: false }
    }
    // The status was deleted and its record left behind: store it again.
    await db
      .deleteFrom('bluesky_records')
      .where('statusId', '=', stored.statusId)
      .execute()
  }

  const statusId = blueskyPostId(did, rkey)
  try {
    const written = await inTransaction(db, async (trx) => {
      // Again inside the write, under the URI's lock: the
      // copy may have been removed since the check above.
      await lockBlueskyRecord(trx, uri)
      if (await isBlueskyRecordTombstoned(trx, { uri })) return false
      // The note writer keeps the counters, recipients and search index the
      // same as for any other status.
      await createNoteWithResult(trx, NO_DUPLICATE_RECOVERY, {
        id: statusId,
        url: statusId,
        actorId,
        text,
        to: addressedTo ?? [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        reply: replyToStatusId ?? '',
        createdAt,
        sensitive
      })
      await trx
        .updateTable('statuses')
        // The stored version's time, which a later edit must be newer than
        // (refreshBlueskyPost), not when it was stored here.
        .set({
          network: BLUESKY_NETWORK,
          updatedAt: new Date(editedAt ?? createdAt),
          ...(labels !== undefined
            ? { blueskyLabels: JSON.stringify(labels) }
            : {})
        })
        .where('id', '=', statusId)
        .execute()
      await trx
        .insertInto('bluesky_records')
        .values({ statusId, uri, cid })
        .execute()
      for (const [index, attachment] of attachments.entries()) {
        await createAttachment(trx, {
          actorId,
          statusId,
          mediaType: attachment.mediaType,
          url: attachment.url,
          thumbnailUrl: attachment.thumbnailUrl ?? null,
          width: attachment.width,
          height: attachment.height,
          name: attachment.description,
          ...(attachment.mediaId ? { mediaId: attachment.mediaId } : {}),
          // Attachments read back by createdAt then a random id: keep the
          // post's image order, as createNote does.
          createdAt: createdAt + index
        })
      }
      return true
    })
    return written ? { statusId, created: true } : null
  } catch (error) {
    // Inside a caller's transaction the failed statement aborted it on
    // PostgreSQL, so the error is the caller's to handle.
    if (!isUniqueConstraintError(error) || isInTransaction(db)) throw error
    // A concurrent sync stored the same post first.
    const winner = await getBlueskyRecordByUri(db, { uri })
    if (!winner) throw error
    return { statusId: winner.statusId, created: false }
  }
}

export const isBlueskyRecordTombstoned = async (
  db: Db,
  { uri }: { uri: string }
): Promise<boolean> =>
  Boolean(
    await db
      .selectFrom('bluesky_record_tombstones')
      .select('uri')
      .where('uri', '=', uri)
      .executeTakeFirst()
  )

const toRecord = (row: Selectable<BlueskyRecords>): BlueskyRecord => ({
  statusId: row.statusId,
  uri: row.uri,
  cid: row.cid,
  createdAt: getCompatibleTime(row.createdAt)
})

export const getBlueskyRecordByStatusId = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<BlueskyRecord | null> => {
  const row = await db
    .selectFrom('bluesky_records')
    .selectAll()
    .where('statusId', '=', statusId)
    .executeTakeFirst()
  return row ? toRecord(row) : null
}

export const getBlueskyRecordByUri = async (
  db: Db,
  { uri }: { uri: string }
): Promise<BlueskyRecord | null> => {
  const row = await db
    .selectFrom('bluesky_records')
    .selectAll()
    .where('uri', '=', uri)
    .executeTakeFirst()
  return row ? toRecord(row) : null
}

export const isBlueskyPostInHome = async (
  db: Db,
  { actorId, statusId }: { actorId: string; statusId: string }
): Promise<boolean> =>
  Boolean(
    await db
      .selectFrom('timelines')
      .select('id')
      .where('actorId', '=', actorId)
      .where('timeline', '=', Timeline.MAIN)
      .where('statusId', '=', statusId)
      .executeTakeFirst()
  )

export const removeBoostsOfStatusFromHome = async (
  db: Db,
  { actorId, statusId }: { actorId: string; statusId: string }
): Promise<void> => {
  await db
    .deleteFrom('timelines')
    .where('actorId', '=', actorId)
    .where('timeline', '=', Timeline.MAIN)
    .where('statusId', 'in', (eb) =>
      eb
        .selectFrom('statuses')
        .select('statuses.id')
        .where('statuses.type', '=', StatusType.enum.Announce)
        .where('statuses.originalStatusId', '=', statusId)
    )
    .execute()
}

// Follows, interactions and the sync state are what the DID did, so they are
// keyed by the owner of the acting actor (blueskyAccount/owner.ts); callers pass
// the acting profile.
export const createBlueskyFollow = async (
  db: Db,
  {
    actorId,
    targetActorId,
    uri
  }: { actorId: string; targetActorId: string; uri: string }
): Promise<void> => {
  await db
    .insertInto('bluesky_follows')
    .values({ actorId: blueskyOwnerIdOf(db, actorId), targetActorId, uri })
    .onConflict((oc) =>
      oc.columns(['actorId', 'targetActorId']).doUpdateSet({ uri })
    )
    .execute()
}

export const deleteBlueskyFollow = async (
  db: Db,
  { actorId, targetActorId }: { actorId: string; targetActorId: string }
): Promise<void> => {
  await db
    .deleteFrom('bluesky_follows')
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where('targetActorId', '=', targetActorId)
    .execute()
}

export const getBlueskyFollow = async (
  db: Db,
  { actorId, targetActorId }: { actorId: string; targetActorId: string }
): Promise<BlueskyFollow | null> => {
  const row = await db
    .selectFrom('bluesky_follows')
    .selectAll()
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where('targetActorId', '=', targetActorId)
    .executeTakeFirst()
  return row
    ? {
        actorId: row.actorId,
        targetActorId: row.targetActorId,
        uri: row.uri,
        createdAt: getCompatibleTime(row.createdAt)
      }
    : null
}

export const getBlueskyFollowTargetIds = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<string[]> => {
  const rows = await db
    .selectFrom('bluesky_follows')
    .select('targetActorId')
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .execute()
  return rows.map((row) => row.targetActorId)
}

const toInteraction = (
  row: Selectable<BlueskyInteractions>
): BlueskyInteraction => ({
  actorId: row.actorId,
  statusId: row.statusId,
  kind: row.kind as BlueskyInteractionKind,
  uri: row.uri,
  createdAt: getCompatibleTime(row.createdAt)
})

export const getBlueskyInteraction = async (
  db: Db,
  {
    actorId,
    statusId,
    kind
  }: { actorId: string; statusId: string; kind: BlueskyInteractionKind }
): Promise<BlueskyInteraction | null> => {
  const row = await db
    .selectFrom('bluesky_interactions')
    .selectAll()
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where('statusId', '=', statusId)
    .where('kind', '=', kind)
    .executeTakeFirst()
  return row ? toInteraction(row) : null
}

export const createBlueskyInteraction = async (
  db: Db,
  {
    actorId,
    statusId,
    kind,
    uri
  }: {
    actorId: string
    statusId: string
    kind: BlueskyInteractionKind
    uri: string
  }
): Promise<void> => {
  await db
    .insertInto('bluesky_interactions')
    .values({ actorId: blueskyOwnerIdOf(db, actorId), statusId, kind, uri })
    .onConflict((oc) => oc.columns(['actorId', 'statusId', 'kind']).doNothing())
    .execute()
}

export const deleteBlueskyInteraction = async (
  db: Db,
  {
    actorId,
    statusId,
    kind
  }: { actorId: string; statusId: string; kind: BlueskyInteractionKind }
): Promise<void> => {
  await db
    .deleteFrom('bluesky_interactions')
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where('statusId', '=', statusId)
    .where('kind', '=', kind)
    .execute()
}

const isValidCount = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

export const setBlueskyPostCounts = async (
  db: Db,
  {
    statusId,
    likes,
    reposts,
    replies
  }: {
    statusId: string
    likes?: number | null
    reposts?: number | null
    replies?: number | null
  }
): Promise<void> => {
  const currentTime = new Date()
  const entries: [string, number | null | undefined][] = [
    [CounterKey.totalLike(statusId), likes],
    [CounterKey.totalReblog(statusId), reposts],
    [CounterKey.totalReply(statusId), replies]
  ]
  await Promise.all(
    entries
      .filter((entry): entry is [string, number] => isValidCount(entry[1]))
      .map(([key, value]) => setCounterValue(db, key, value, currentTime))
  )
}

/**
 * Makes a stored Bluesky post's quote edge `quote`, or removes it for null. A
 * new edge also turns the post's old "Quoted post" paragraph into the marked
 * fallback the quote card hides (records.ts `quotedPostLinkParagraph`). Only a
 * Bluesky post's edge is written: a status of this server keeps its own.
 */
export const setBlueskyPostQuote = async (
  db: Db,
  { statusId, quote }: SetBlueskyPostQuoteParams
): Promise<void> => {
  if (!quote) {
    // Most posts quote nothing: one statement, no read.
    await db
      .deleteFrom('status_quotes')
      .where('statusId', '=', statusId)
      .where(
        'statusId',
        'in',
        db
          .selectFrom('statuses')
          .select('id')
          .where('id', '=', statusId)
          .where('network', '=', BLUESKY_NETWORK)
      )
      .execute()
    return
  }
  const record = await db
    .selectFrom('bluesky_records')
    .select('uri')
    .where('statusId', '=', statusId)
    .executeTakeFirst()
  if (!record) return
  await inTransaction(db, async (trx) => {
    // The lock refreshBlueskyPost takes: an edit written meanwhile must not be
    // overwritten with the text read here.
    await lockBlueskyRecord(trx, record.uri)
    const status = await trx
      .selectFrom('statuses')
      .select(['network', 'content'])
      .where('id', '=', statusId)
      .executeTakeFirst()
    if (status?.network !== BLUESKY_NETWORK) return
    const existing = await trx
      .selectFrom('status_quotes')
      .select(['quotedStatusId', 'state'])
      .where('statusId', '=', statusId)
      .executeTakeFirst()
    if (
      existing?.quotedStatusId === quote.quotedStatusId &&
      existing.state === quote.state
    ) {
      return
    }
    const currentTime = new Date()
    // An upsert: another store of the same post (a second Home sync) may
    // write the edge between the read and this write.
    await trx
      .insertInto('status_quotes')
      .values({
        statusId,
        quotedStatusId: quote.quotedStatusId,
        state: quote.state,
        quoteRequestId: null,
        authorizationUri: null,
        createdAt: currentTime,
        updatedAt: currentTime
      })
      .onConflict((oc) =>
        oc.column('statusId').doUpdateSet({
          quotedStatusId: quote.quotedStatusId,
          state: quote.state,
          updatedAt: currentTime
        })
      )
      .execute()
    const content = getCompatibleJSON<Record<string, unknown>>(
      status.content ?? {}
    )
    const text = typeof content.text === 'string' ? content.text : null
    const legacy = quote.legacyLinkHtml.find((html) => text?.includes(html))
    if (text !== null && legacy) {
      await trx
        .updateTable('statuses')
        .set({
          content: JSON.stringify({
            ...content,
            text: text.replace(legacy, quote.linkHtml)
          })
        })
        .where('id', '=', statusId)
        .execute()
    }
  })
}

export const updateBlueskyAccountSync = async (
  db: Db,
  {
    actorId,
    lastSyncedAt,
    syncError
  }: {
    actorId: string
    lastSyncedAt?: number | null
    syncError?: string | null
  }
): Promise<void> => {
  if (lastSyncedAt === undefined && syncError === undefined) return
  await db
    .updateTable('bluesky_accounts')
    .set({
      ...(lastSyncedAt !== undefined
        ? {
            lastSyncedAt: lastSyncedAt === null ? null : new Date(lastSyncedAt)
          }
        : null),
      ...(syncError !== undefined ? { syncError } : null)
    })
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .execute()
}

export const toBlueskyCrosspost = (
  row: Selectable<BlueskyCrossposts>
): BlueskyCrosspost => ({
  statusId: row.statusId,
  actorId: row.actorId,
  did: row.did ?? null,
  uri: row.uri ?? null,
  cid: row.cid ?? null,
  state: row.state as BlueskyCrosspostState,
  error: row.error ?? null,
  createdAt: getCompatibleTime(row.createdAt),
  updatedAt: getCompatibleTime(row.updatedAt)
})

export const getBlueskyCrosspost = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<BlueskyCrosspost | null> => {
  const row = await db
    .selectFrom('bluesky_crossposts')
    .selectAll()
    .where('statusId', '=', statusId)
    .executeTakeFirst()
  return row ? toBlueskyCrosspost(row) : null
}

export const getBlueskyCrosspostByUri = async (
  db: Db,
  { uri }: { uri: string }
): Promise<BlueskyCrosspost | null> => {
  const row = await db
    .selectFrom('bluesky_crossposts')
    .selectAll()
    .where('uri', '=', uri)
    .executeTakeFirst()
  return row ? toBlueskyCrosspost(row) : null
}

// A link may rewrite a post when it is hosted here or its stored session's
// grant covers putRecord (client.ts, storedSessionCanEditPosts).
const linkCanEditPosts = (
  authType: string | null | undefined,
  canEditPosts: unknown
) => authType === 'hosted' || (Boolean(authType) && Boolean(canEditPosts))

export const canSendBlueskyPostEdits = async (
  db: Db,
  { actorId, did }: { actorId: string; did: string }
): Promise<boolean> => {
  const row = await db
    .selectFrom('bluesky_accounts')
    .leftJoin(
      'bluesky_sessions',
      'bluesky_sessions.did',
      'bluesky_accounts.did'
    )
    .select(['bluesky_accounts.authType', 'bluesky_sessions.canEditPosts'])
    // A hosted account's row is held by its owner (owner.ts).
    .where('bluesky_accounts.actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where('bluesky_accounts.did', '=', did)
    .executeTakeFirst()
  return linkCanEditPosts(row?.authType, row?.canEditPosts)
}

// The cross-post rows of a page of statuses, keyed by statusId. Batched so the
// status hydration does not run one lookup per status. `actorId` narrows the
// read to the rows of that actor's own statuses: a cross-post row's actorId is
// the status's author, and only the author ever sees the row.
export const getBlueskyCrosspostsByStatusIds = async (
  db: Db,
  { statusIds, actorId }: { statusIds: string[]; actorId?: string }
): Promise<Map<string, BlueskyCrosspost>> => {
  const crossposts = new Map<string, BlueskyCrosspost>()
  if (statusIds.length === 0) return crossposts
  const rows = await selectInChunks(
    db,
    statusIds,
    (chunk) => {
      const query = db
        .selectFrom('bluesky_crossposts')
        .leftJoin(
          'bluesky_post_edits',
          'bluesky_post_edits.uri',
          'bluesky_crossposts.uri'
        )
        // The author's link to the copy's account, if it still is one; a
        // hosted account's row is held by its owner (owner.ts).
        .leftJoin('bluesky_accounts', (join) =>
          join
            .on(
              'bluesky_accounts.actorId',
              '=',
              blueskyOwnerIdOf(
                db,
                sql.ref<string>('bluesky_crossposts.actorId')
              )
            )
            .onRef('bluesky_accounts.did', '=', 'bluesky_crossposts.did')
        )
        .leftJoin(
          'bluesky_sessions',
          'bluesky_sessions.did',
          'bluesky_crossposts.did'
        )
        .selectAll('bluesky_crossposts')
        .select([
          'bluesky_post_edits.state as editState',
          'bluesky_post_edits.error as editError',
          'bluesky_accounts.authType as linkAuthType',
          'bluesky_sessions.canEditPosts as linkCanEditPosts'
        ])
        .where('bluesky_crossposts.statusId', 'in', chunk)
      return (
        actorId
          ? query.where('bluesky_crossposts.actorId', '=', actorId)
          : query
      ).execute()
    },
    // The owner lookup and the actor filter bind a few literals of their own.
    20
  )
  for (const {
    editState,
    editError,
    linkAuthType,
    linkCanEditPosts: canEditPosts,
    ...row
  } of rows) {
    crossposts.set(row.statusId, {
      ...toBlueskyCrosspost(row),
      editGranted: linkCanEditPosts(linkAuthType, canEditPosts),
      editState: (editState as BlueskyPostEditState | null) ?? null,
      // Why the copy takes no edit: the skipped edit's reason, or why Bluesky
      // kept the earlier version (the reason its author was told).
      editReason:
        editState === 'skipped' || editState === 'not_shown'
          ? (editError ?? null)
          : null
    })
  }
  return crossposts
}

export const claimBlueskyCrosspost = async (
  db: Db,
  {
    statusId,
    actorId,
    did
  }: { statusId: string; actorId: string; did?: string | null }
): Promise<boolean> => {
  const result = await db
    .insertInto('bluesky_crossposts')
    .values({
      statusId,
      actorId,
      did: did ?? null,
      state: 'pending',
      updatedAt: new Date()
    })
    .onConflict((oc) => oc.column('statusId').doNothing())
    .executeTakeFirst()
  return Number(result.numInsertedOrUpdatedRows ?? 0) > 0
}

export const setBlueskyCrosspostDid = async (
  db: Db,
  { statusId, did }: { statusId: string; did: string }
): Promise<string | null> => {
  await db
    .updateTable('bluesky_crossposts')
    .set({ did })
    .where('statusId', '=', statusId)
    .where('did', 'is', null)
    .execute()
  // Read back instead of trusting the write: a concurrent pin may have won, and
  // the caller must post only through the DID the row actually holds.
  const row = await db
    .selectFrom('bluesky_crossposts')
    .select('did')
    .where('statusId', '=', statusId)
    .executeTakeFirst()
  return row?.did ?? null
}

export const beginBlueskyCrosspostAttempt = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<string | null> => {
  const now = new Date()
  const attemptId = crypto.randomUUID()
  const result = await db
    .updateTable('bluesky_crossposts')
    .set({ state: 'posting', attemptId, updatedAt: now })
    .where('statusId', '=', statusId)
    .where((eb) =>
      eb.or([
        eb('state', '=', 'pending'),
        eb.and([
          eb('state', '=', 'posting'),
          eb(
            'updatedAt',
            '<',
            timestampValue(now.getTime() - STALE_CROSSPOST_MS)
          )
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0 ? attemptId : null
}

export const releaseBlueskyCrosspostAttempt = async (
  db: Db,
  { statusId, attemptId }: { statusId: string; attemptId: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_crossposts')
    .set({ state: 'pending', attemptId: null, updatedAt: new Date() })
    .where('statusId', '=', statusId)
    .where('state', '=', 'posting')
    .where('attemptId', '=', attemptId)
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const markBlueskyCrosspostPosted = async (
  db: Db,
  {
    statusId,
    attemptId,
    uri,
    cid
  }: { statusId: string; attemptId: string; uri: string; cid: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const result = await trx
      .updateTable('bluesky_crossposts')
      .set({
        uri,
        cid,
        state: 'posted',
        attemptId: null,
        error: null,
        updatedAt: new Date()
      })
      .where('statusId', '=', statusId)
      .where('state', '=', 'posting')
      .where('attemptId', '=', attemptId)
      .executeTakeFirst()
    if (Number(result.numUpdatedRows ?? 0) === 0) return false
    // Cross-posting a post again (after a narrow, say) writes the same
    // deterministic rkey: the record is live again, so its copy may be stored.
    await trx
      .deleteFrom('bluesky_record_tombstones')
      .where('uri', '=', uri)
      .execute()
    return true
  })

export const markBlueskyCrosspostFailed = async (
  db: Db,
  {
    statusId,
    attemptId,
    error
  }: { statusId: string; attemptId: string; error: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_crossposts')
    .set({ state: 'failed', attemptId: null, error, updatedAt: new Date() })
    .where('statusId', '=', statusId)
    .where('state', '=', 'posting')
    .where('attemptId', '=', attemptId)
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const markBlueskyCrosspostFailedIfAttemptable = async (
  db: Db,
  { statusId, error }: { statusId: string; error: string }
): Promise<boolean> => {
  const now = new Date()
  const result = await db
    .updateTable('bluesky_crossposts')
    .set({ state: 'failed', attemptId: null, error, updatedAt: now })
    .where('statusId', '=', statusId)
    .where((eb) =>
      eb.or([
        eb('state', '=', 'pending'),
        eb.and([
          eb('state', '=', 'posting'),
          eb(
            'updatedAt',
            '<',
            timestampValue(now.getTime() - STALE_CROSSPOST_MS)
          )
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

// Moves a failed cross-post, or a pending/posting one whose job never finished
// (older than STALE_CROSSPOST_MS), back to pending. Returns whether a row was
// reset.
export const resetBlueskyCrosspostForRetry = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<boolean> => {
  const now = new Date()
  const result = await db
    .updateTable('bluesky_crossposts')
    .set({ state: 'pending', attemptId: null, error: null, updatedAt: now })
    .where('statusId', '=', statusId)
    .where((eb) =>
      eb.or([
        eb('state', '=', 'failed'),
        eb.and([
          eb('state', 'in', ['pending', 'posting']),
          eb(
            'updatedAt',
            '<',
            timestampValue(now.getTime() - STALE_CROSSPOST_MS)
          )
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const deleteBlueskyCrosspost = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<BlueskyCrosspost | null> => {
  const deleted = await db
    .deleteFrom('bluesky_crossposts')
    .where('statusId', '=', statusId)
    .returningAll()
    .executeTakeFirst()
  return deleted ? toBlueskyCrosspost(deleted) : null
}

export const deleteBlueskyCrosspostWithQueueJob = async (
  db: Db,
  {
    statusId,
    buildQueueJob
  }: {
    statusId: string
    buildQueueJob: (crosspost: BlueskyCrosspost) => CreateQueueJobParams | null
  }
): Promise<BlueskyCrosspost | null> =>
  inTransaction(db, async (trx) => {
    const deleted = await deleteBlueskyCrosspost(trx, { statusId })
    if (!deleted) return null
    const queueJob = buildQueueJob(deleted)
    if (queueJob) {
      await createQueueJob(trx, queueJob)
    }
    return deleted
  })

export const deleteBlueskyCrosspostUnlessPosted = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<{ crosspost: BlueskyCrosspost; deleted: boolean } | null> =>
  inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('bluesky_crossposts')
        .selectAll()
        .where('statusId', '=', statusId)
    ).executeTakeFirst()
    if (!row) return null
    const crosspost = toBlueskyCrosspost(row)
    if (
      crosspost.state === 'failed' ||
      (crosspost.state === 'posted' && Boolean(crosspost.uri))
    ) {
      return { crosspost, deleted: false }
    }
    await trx
      .deleteFrom('bluesky_crossposts')
      .where('statusId', '=', statusId)
      .execute()
    return { crosspost, deleted: true }
  })

export const deleteBlueskyCrosspostIfAttemptable = async (
  db: Db,
  { statusId }: { statusId: string }
): Promise<boolean> => {
  const now = new Date()
  const result = await db
    .deleteFrom('bluesky_crossposts')
    .where('statusId', '=', statusId)
    .where((eb) =>
      eb.or([
        eb('state', '=', 'pending'),
        eb.and([
          eb('state', '=', 'posting'),
          eb(
            'updatedAt',
            '<',
            timestampValue(now.getTime() - STALE_CROSSPOST_MS)
          )
        ])
      ])
    )
    .executeTakeFirst()
  return Number(result.numDeletedRows ?? 0) > 0
}

export const blueskyQueries = {
  upsertBlueskyActor,
  upsertBlueskyPost,
  addBlueskyPostVersions,
  getBlueskyRecordByStatusId,
  getBlueskyRecordByUri,
  isBlueskyRecordTombstoned,
  isBlueskyPostInHome,
  removeBoostsOfStatusFromHome,
  createBlueskyFollow,
  deleteBlueskyFollow,
  getBlueskyFollow,
  getBlueskyFollowTargetIds,
  getBlueskyInteraction,
  createBlueskyInteraction,
  deleteBlueskyInteraction,
  setBlueskyPostCounts,
  setBlueskyPostQuote,
  updateBlueskyAccountSync,
  getBlueskyCrosspost,
  getBlueskyCrosspostByUri,
  getBlueskyCrosspostsByStatusIds,
  canSendBlueskyPostEdits,
  claimBlueskyCrosspost,
  setBlueskyCrosspostDid,
  beginBlueskyCrosspostAttempt,
  releaseBlueskyCrosspostAttempt,
  markBlueskyCrosspostPosted,
  markBlueskyCrosspostFailed,
  markBlueskyCrosspostFailedIfAttemptable,
  resetBlueskyCrosspostForRetry,
  deleteBlueskyCrosspost,
  deleteBlueskyCrosspostWithQueueJob,
  deleteBlueskyCrosspostUnlessPosted,
  deleteBlueskyCrosspostIfAttemptable
}
