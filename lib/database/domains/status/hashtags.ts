import { type Selectable, sql } from 'kysely'

import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import { indexHashtagSearchDocument } from '@/lib/database/domains/search/hashtags'
import {
  getHashtagStorageNames,
  normalizeHashtagSearchName
} from '@/lib/database/domains/search/rows'
import type {
  CreateTagParams,
  DecreaseHashtagCounterParams,
  DeleteStatusTagsByTypeParams,
  GetHashtagCounterParams,
  GetHashtagStatusesPageParams,
  GetHashtagStatusesPageResult,
  GetStatusesByHashtagParams,
  GetTagsForStatusesParams,
  GetTagsParams,
  IncreaseHashtagCounterParams,
  StatusHydration
} from '@/lib/database/domains/status/types'
import type { Db } from '@/lib/database/kysely'
import {
  decreaseCounterValue,
  getCounterValue,
  increaseCounterValue
} from '@/lib/database/kysely/counter'
import type { Tags } from '@/lib/database/kysely/db'
import { selectInChunks } from '@/lib/database/kysely/inList'
import { pastKeyset } from '@/lib/database/kysely/keyset'
import { isStatusOutOfScope } from '@/lib/database/kysely/visibility/domainScope'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { PUBLIC_ACTIVITY_RECIPIENTS } from '@/lib/database/kysely/visibility/potentiallyReadable'
import { CounterKey } from '@/lib/database/utils/counter'
import { type Status, StatusType } from '@/lib/types/domain/status'
import { Tag } from '@/lib/types/domain/tag'
import { MAX_HASHTAG_NAME_LENGTH } from '@/lib/utils/text/mastodonHashtag'

// A status's tags, the hashtag timeline, the admin hashtag page and the
// hashtag counters: the reads, the tag writes and the counter adjustments.

const parseTagRow = (row: Selectable<Tags>): Tag =>
  Tag.parse({
    ...row,
    // getCompatibleTime threw a TypeError on a NULL timestamp; it reads as 0.
    createdAt: row.createdAt ?? 0,
    updatedAt: row.updatedAt ?? 0
  })

export const getTags = async (
  db: Db,
  { statusId }: GetTagsParams
): Promise<Tag[]> => {
  const rows = await db
    .selectFrom('tags')
    .selectAll()
    .where('statusId', '=', statusId)
    .execute()
  return rows.map(parseTagRow)
}

export const getTagsForStatuses = async (
  db: Db,
  { statusIds }: GetTagsForStatusesParams
): Promise<Map<string, Tag[]>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const tagsByStatusId = new Map<string, Tag[]>(
    uniqueStatusIds.map((statusId) => [statusId, []])
  )
  if (uniqueStatusIds.length === 0) return tagsByStatusId

  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    db.selectFrom('tags').selectAll().where('statusId', 'in', chunk).execute()
  )
  for (const row of rows) {
    if (!row.statusId) continue
    tagsByStatusId.get(row.statusId)?.push(parseTagRow(row))
  }
  return tagsByStatusId
}

// The hashtag rows of publicly addressed Notes and Polls whose tag is one of
// `names`, joined to their status and its public recipients.
const publicHashtagStatuses = (db: Db, names: string[]) =>
  db
    .selectFrom('tags')
    .innerJoin('statuses', 'tags.statusId', 'statuses.id')
    .innerJoin('recipients', 'statuses.id', 'recipients.statusId')
    .where('tags.type', '=', 'hashtag')
    .where('tags.nameNormalized', 'in', names)
    .where('recipients.actorId', 'in', PUBLIC_ACTIVITY_RECIPIENTS)
    .where('statuses.type', 'in', [StatusType.enum.Note, StatusType.enum.Poll])

// The createdAt of a cursor status. `undefined` when the status does not
// exist, `null` when it has no createdAt.
const getCursorCreatedAt = async (db: Db, statusId: string) => {
  const row = await db
    .selectFrom('statuses')
    .select('createdAt')
    .where('id', '=', statusId)
    .limit(1)
    .executeTakeFirst()
  return row ? row.createdAt : undefined
}

export const getStatusesByHashtag = async (
  db: Db,
  hydration: StatusHydration,
  {
    hashtag,
    currentActorId,
    limit = PER_PAGE_LIMIT,
    minStatusId,
    maxStatusId,
    onlyMedia = false,
    local = false,
    remote = false,
    listedOnly = false,
    scope,
    anyTags = [],
    allTags = [],
    noneTags = []
  }: GetStatusesByHashtagParams
): Promise<Status[]> => {
  // `any[]` widens the primary tag match: a status qualifies when it carries
  // the main hashtag OR any of the additional tags (Mastodon semantics).
  const normalizedNames = [hashtag, ...anyTags].flatMap(getHashtagStorageNames)
  // An empty list selects nothing; PostgreSQL rejects `in ()`, so the empty
  // case returns the empty page itself.
  if (normalizedNames.length === 0) return []

  let query = publicHashtagStatuses(db, normalizedNames)
    .select(['statuses.id', 'statuses.createdAt'])
    .distinct()
    .orderBy('statuses.createdAt', 'desc')
    .orderBy('statuses.id', 'desc')
    .limit(limit)

  // A local author on the other side of the scope is never listed, so `local`
  // below leaves only this domain's own.
  if (scope) {
    query = query.where((eb) => eb.not(isStatusOutOfScope(eb, scope)))
  }

  // The join above admits a public recipient in `cc` too (unlisted); a listed
  // status has it in `to`.
  if (listedOnly) {
    query = query.where('recipients.type', '=', 'to')
  }

  // `all[]`: every additional tag must also be present on the status.
  for (const tag of allTags) {
    const lookupNames = getHashtagStorageNames(tag)
    if (lookupNames.length === 0) {
      query = query.where(sql<boolean>`1 = 0`)
      continue
    }
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('tags as all_tags')
          .select(sql.lit(1).as('one'))
          .whereRef('all_tags.statusId', '=', 'statuses.id')
          .where('all_tags.type', '=', 'hashtag')
          .where('all_tags.nameNormalized', 'in', lookupNames)
      )
    )
  }

  // `none[]`: statuses carrying any of these tags are excluded.
  const noneLookupNames = noneTags.flatMap(getHashtagStorageNames)
  if (noneLookupNames.length > 0) {
    query = query.where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('tags as none_tags')
            .select(sql.lit(1).as('one'))
            .whereRef('none_tags.statusId', '=', 'statuses.id')
            .where('none_tags.type', '=', 'hashtag')
            .where('none_tags.nameNormalized', 'in', noneLookupNames)
        )
      )
    )
  }

  if (onlyMedia) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('attachments')
          .select(sql.lit(1).as('one'))
          .whereRef('attachments.statusId', '=', 'statuses.id')
      )
    )
  }

  // Mastodon `local`/`remote` scope. A status is local when its author is an
  // actor this server hosts (privateKey set), mirroring the LOCAL_PUBLIC
  // timeline selection; remote is the complement (including statuses whose
  // author has no actors row at all).
  if (local !== remote) {
    query = query.where((eb) => {
      const authorIsLocal = eb.exists(
        eb
          .selectFrom('actors')
          .select(sql.lit(1).as('one'))
          .whereRef('actors.id', '=', 'statuses.actorId')
          .where(isLocalActor)
      )
      return local ? authorIsLocal : eb.not(authorIsLocal)
    })
  }

  if (maxStatusId) {
    const createdAt = await getCursorCreatedAt(db, maxStatusId)
    // An unresolvable cursor yields no page, matching the repo-wide keyset
    // convention (bookmark/block/follow/mute/scheduledStatus) rather than
    // silently falling back to the first page. A cursor with no createdAt is
    // an empty page too: `createdAt < NULL` is never true, on both arms of
    // the keyset.
    if (createdAt === undefined || createdAt === null) return []
    query = query.where((eb) =>
      pastKeyset(
        eb,
        { createdAt, tieBreaker: maxStatusId },
        '<',
        'statuses.id',
        'statuses.createdAt'
      )
    )
  }

  if (minStatusId) {
    const createdAt = await getCursorCreatedAt(db, minStatusId)
    if (createdAt === undefined || createdAt === null) return []
    query = query.where((eb) =>
      pastKeyset(
        eb,
        { createdAt, tieBreaker: minStatusId },
        '>',
        'statuses.id',
        'statuses.createdAt'
      )
    )
  }

  const rows = await query.execute()
  const statusIds = rows.map((row) => row.id)
  if (statusIds.length === 0) return []
  return hydration.getStatusesByIds({ statusIds, currentActorId })
}

export const getHashtagStatusesPage = async (
  db: Db,
  hydration: StatusHydration,
  { hashtag, limit, offset }: GetHashtagStatusesPageParams
): Promise<GetHashtagStatusesPageResult> => {
  const normalizedNames = getHashtagStorageNames(hashtag)
  // An empty list selects nothing: no rows and a zero count.
  if (normalizedNames.length === 0) return { statuses: [], total: 0 }

  const [rows, countRow] = await Promise.all([
    publicHashtagStatuses(db, normalizedNames)
      .select(['statuses.id', 'statuses.createdAt'])
      .distinct()
      .orderBy('statuses.createdAt', 'desc')
      .orderBy('statuses.id', 'desc')
      .limit(limit)
      .offset(offset)
      .execute(),
    publicHashtagStatuses(db, normalizedNames)
      .select((eb) => eb.fn.count('statuses.id').distinct().as('count'))
      .executeTakeFirst()
  ])

  const statusIds = rows.map((row) => row.id)
  const statuses =
    statusIds.length > 0 ? await hydration.getStatusesByIds({ statusIds }) : []
  return {
    statuses,
    total: Number(countRow?.count ?? 0)
  }
}

export const getHashtagCounter = async (
  db: Db,
  { hashtag, scope }: GetHashtagCounterParams
): Promise<number> => {
  if (!scope) {
    return getCounterValue(
      db,
      CounterKey.totalHashtag(normalizeHashtagSearchName(hashtag))
    )
  }
  // The counter covers every domain, so a scoped count reads the posts.
  const names = getHashtagStorageNames(hashtag)
  if (names.length === 0) return 0
  const row = await publicHashtagStatuses(db, names)
    .where((eb) => eb.not(isStatusOutOfScope(eb, scope)))
    .select((eb) => eb.fn.count('statuses.id').distinct().as('count'))
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

// The hashtag tags of `statusIds`, in no particular order. One value of each
// statement is the tag type. updateNoteVisibility and the status and actor
// deletions use it.
export const selectHashtagTagsByStatusIds = (db: Db, statusIds: string[]) =>
  selectInChunks(
    db,
    statusIds,
    (chunk) =>
      db
        .selectFrom('tags')
        .select(['statusId', 'name'])
        .where('type', '=', 'hashtag')
        .where('statusId', 'in', chunk)
        .$narrowType<{ statusId: string; name: string }>()
        .execute(),
    1
  )

export const createTag = async (
  db: Db,
  { statusId, name, value, type, skipSearchIndex = false }: CreateTagParams
): Promise<Tag> => {
  const currentTime = new Date()

  const data = Tag.parse({
    id: crypto.randomUUID(),
    statusId,
    type,
    name,
    value: value || '',
    createdAt: currentTime.getTime(),
    updatedAt: currentTime.getTime()
  })
  await db
    .insertInto('tags')
    .values({
      id: data.id,
      statusId: data.statusId,
      type: data.type,
      name: data.name,
      value: data.value,
      ...(type === 'hashtag'
        ? {
            // Folding can lengthen a name (`ﷺ` is 18 characters) past the
            // column; an imported name was never checked against that.
            nameNormalized: `#${normalizeHashtagSearchName(name)}`.slice(
              0,
              MAX_HASHTAG_NAME_LENGTH
            )
          }
        : undefined),
      createdAt: currentTime,
      updatedAt: currentTime
    })
    .execute()
  if (type === 'hashtag' && !skipSearchIndex) {
    // Hashtag search stores an aggregate across all public statuses for the
    // tag, so the inserted row alone is not enough to update the document.
    await indexHashtagSearchDocument(db, { hashtag: name })
  }
  return data
}

export const deleteStatusTagsByType = async (
  db: Db,
  { statusId, type }: DeleteStatusTagsByTypeParams
): Promise<void> => {
  await db
    .deleteFrom('tags')
    .where('statusId', '=', statusId)
    .where('type', '=', type)
    .execute()
}

export const increaseHashtagCounter = (
  db: Db,
  { hashtag }: IncreaseHashtagCounterParams
): Promise<void> =>
  increaseCounterValue(
    db,
    CounterKey.totalHashtag(normalizeHashtagSearchName(hashtag))
  )

export const decreaseHashtagCounter = (
  db: Db,
  { hashtag }: DecreaseHashtagCounterParams
): Promise<void> =>
  decreaseCounterValue(
    db,
    CounterKey.totalHashtag(normalizeHashtagSearchName(hashtag))
  )
