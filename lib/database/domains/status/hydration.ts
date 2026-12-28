import type { Selectable } from 'kysely'

import { isBlueskyEditSendingEnabled } from '@/lib/config/bluesky'
import {
  getActorFromId,
  getActorsFromIds
} from '@/lib/database/domains/actor/lookups'
import {
  type BlueskyPairLink,
  getBlueskyPairLinks
} from '@/lib/database/domains/bluesky/nativeCopies'
import { getBlueskyPostEdit } from '@/lib/database/domains/bluesky/postEdits'
import {
  STALE_CROSSPOST_ERROR,
  STALE_CROSSPOST_MS,
  canSendBlueskyPostEdits,
  getBlueskyCrosspostByUri,
  getBlueskyCrosspostsByStatusIds,
  getBlueskyRecordByStatusId
} from '@/lib/database/domains/bluesky/queries'
import type { BlueskyCrosspost } from '@/lib/database/domains/bluesky/types'
import { getActorBookmark } from '@/lib/database/domains/bookmark/queries'
import { parseElevationSeries } from '@/lib/database/domains/fitnessFile/rows'
import { isActorLikedStatus } from '@/lib/database/domains/like/queries'
import {
  createLinkPreviewAuthorLookup,
  resolveLinkPreviewAuthors
} from '@/lib/database/domains/linkPreview/authors'
import {
  getStatusLinkPreviews,
  toStatusLinkPreview
} from '@/lib/database/domains/linkPreview/queries'
import {
  getAttachments,
  getAttachmentsForStatuses
} from '@/lib/database/domains/media/queries'
import { coercePollEndAt } from '@/lib/database/domains/status/coercePollEndAt'
import {
  getTags,
  getTagsForStatuses
} from '@/lib/database/domains/status/hashtags'
import {
  getStatusEditHistoriesForStatuses,
  getStatusEditHistory
} from '@/lib/database/domains/status/history'
import { getActorAnnouncedStatusId } from '@/lib/database/domains/status/lookups'
import {
  getActorPollVotes,
  getActorPollVotesForStatuses,
  hasActorVoted
} from '@/lib/database/domains/status/polls'
import {
  getAnnounceOriginalStatusId,
  getStatusActorProfile
} from '@/lib/database/domains/status/rows'
import { storedBlueskyLabels } from '@/lib/database/domains/status/storedModeration'
import type {
  GetStatusParams,
  StatusEditRevision,
  StatusRow
} from '@/lib/database/domains/status/types'
import {
  getDetectedLanguage,
  getDetectedLanguages
} from '@/lib/database/domains/statusDetectedLanguage/queries'
import { getStatusReactionRollups } from '@/lib/database/domains/statusReaction/queries'
import type { Db } from '@/lib/database/kysely'
import {
  getCounterValue,
  getCounterValues
} from '@/lib/database/kysely/counter'
import type { PollChoices } from '@/lib/database/kysely/db'
import {
  chunkArray,
  getWhereInBatchSize,
  selectInChunks
} from '@/lib/database/kysely/inList'
import { CounterKey } from '@/lib/database/utils/counter'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { blueskyPostWebUrl } from '@/lib/services/bluesky/records'
import { isFitnessProcessingStuck } from '@/lib/services/fitness-files/processingState'
import { getStatusEditTransitions } from '@/lib/services/statuses/statusEditChanges'
import type { SQLFitnessFile } from '@/lib/types/database/fitnessFile'
import type { Actor } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import { PollChoice } from '@/lib/types/domain/pollChoice'
import {
  QuoteState,
  type Status,
  StatusAnnounce,
  type StatusLinkPreview,
  StatusNote,
  StatusPoll,
  type StatusQuote,
  StatusType
} from '@/lib/types/domain/status'
import type { Tag } from '@/lib/types/domain/tag'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { BLUESKY_EDIT_WINDOW_MS } from '@/lib/utils/blueskyEditEligibility'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getAttachmentMediaPath } from '@/lib/utils/getAttachmentMediaPath'
import { isRouteMapAttachment } from '@/lib/utils/routeMapAttachmentName'
import { ROUTE_MAP_UPDATE_ERROR } from '@/lib/utils/routeMapUpdateError'

// Status hydration: a `statuses` row read into the domain Status, with its
// recipients, author, attachments, tags, counters, edits, poll, fitness file,
// detected language, quote edge, link preview, reactions and the viewer's own
// like, bookmark, boost and votes. The list reads (./reads.ts) batch the
// per-status lookups for a whole page into a StatusHydrationContext first.

const MAX_ANNOUNCE_RESOLUTION_DEPTH = 10

export type StatusHydrationContext = {
  // Pre-resolved status rows visited while building the context (including
  // Announce targets). A `null` value records a target that was queried and
  // found absent, so dangling Announces do not re-query `statuses`.
  resolvedStatusRows?: Map<string, StatusRow | null>
  // Pre-batched recipients (`to` and `cc` actorIds), keyed by statusId.
  recipientsByStatusId?: Map<string, { to: string[]; cc: string[] }>
  // Pre-batched authors (for both page statuses and Announce targets), keyed
  // by actorId. A `null` value records a missing actor row.
  actorsById?: Map<string, Actor | null>
  // Pre-batched attachments, keyed by statusId (ordered createdAt asc, id asc).
  attachmentsByStatusId?: Map<string, Attachment[]>
  // Pre-batched tags, keyed by statusId.
  tagsByStatusId?: Map<string, Tag[]>
  // Pre-batched like and reblog counters, keyed by statusId.
  totalLikesByStatusId?: Map<string, number>
  totalSharesByStatusId?: Map<string, number>
  // Pre-batched edit histories, keyed by statusId (ordered updatedAt asc, id asc).
  editHistoriesByStatusId?: Map<string, StatusEditRevision[]>
  // Pre-batched primary fitness file with soft-delete-guarded gear names,
  // keyed by statusId (`null` when the status has no live fitness file).
  fitnessFilesByStatusId?: Map<string, StatusFitnessFileRow | null>
  // Pre-batched poll metadata, populated only when the page contains Polls.
  pollChoicesByStatusId?: Map<string, PollChoice[]>
  pollVotersCountsByStatusId?: Map<string, number>
  pollOwnVotesByStatusId?: Map<string, number[]>
  // statusId -> the folder the viewer filed their bookmark of it in (null when
  // unfiled); a status missing from the map is not bookmarked.
  bookmarkFolderIds?: Map<string, string | null>
  likedStatusIds?: Set<string>
  // originalStatusId -> the viewer's own Announce id for it. Only the id is
  // ever consumed, so this batches what would otherwise be a per-status lookup
  // that fully hydrates an Announce just to read `.id` off it.
  announcedStatusIds?: Map<string, string>
  // Pre-batched content-detected languages, keyed by statusId. Viewer-
  // independent (unlike the like/bookmark sets above), so callers populate it
  // for any timeline page regardless of whether a viewer is signed in.
  detectedLanguages?: Record<string, string>
  // Pre-batched quote edges, keyed by the quoting statusId. Viewer-independent;
  // the viewer-relative downgrades happen later in the Mastodon serializer.
  quoteEdges?: Map<string, StatusQuote>
  // Pre-batched link preview cards, keyed by statusId. Viewer-independent, and
  // populated for every fetch for the same reason quote edges are: without it
  // each status in a page falls back to its own lookup.
  linkPreviews?: Map<string, StatusLinkPreview>
  // Pre-batched emoji-reaction rollups, keyed by statusId. Viewer-RELATIVE (the
  // `me` flag), so it is only populated once per page and reused rather than
  // re-queried per status. An absent entry means "the batch did not cover this
  // status", which falls back to a single lookup.
  reactionRollups?: Map<string, StatusReaction[]>
  // Pre-batched cross-post rows, keyed by statusId. Viewer-RELATIVE: read
  // only for a signed-in page, and shown only on the viewer's own statuses.
  blueskyCrossposts?: Map<string, BlueskyCrosspost>
  // Pre-batched other halves of grouped pairs (a post and its Bluesky copy),
  // keyed by statusId. Viewer-independent; an absent map falls back to a
  // single lookup, an absent entry means the status is not half of a pair.
  blueskyPairLinks?: Map<string, BlueskyPairLink>
}

// `toStatusLinkPreview` lives in `@/lib/database/domains/linkPreview/queries`.

export const getStatusLinkPreviewsForIds = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, StatusLinkPreview>> => {
  const records = [...(await getStatusLinkPreviews(db, { statusIds }))]
  const previews = await resolveLinkPreviewAuthors(
    records.map(([, record]) => toStatusLinkPreview(record)),
    createLinkPreviewAuthorLookup(db)
  )
  return new Map(
    records.map(([statusId], index) => [statusId, previews[index]])
  )
}

// On a status with a live fitness file, the route map leads its attachments:
// the one showing the primary file's `mapImagePath`, else the first flagged
// `isRouteMap` (a map the photo editor re-rendered no longer shows that path).
// Any other status keeps the order it stores.
const sortAttachmentsForFitnessMap = <
  T extends { id: string; url: string; isRouteMap?: boolean }
>(
  attachments: T[],
  fitnessFile?: { mapImagePath?: string | null } | null
): T[] => {
  if (!fitnessFile) return attachments
  const mapImagePath = fitnessFile.mapImagePath
  const normalizedMapImagePath = mapImagePath
    ? decodeURIComponent(mapImagePath).replace(/^\/+/, '')
    : null
  const mapAttachment =
    (normalizedMapImagePath
      ? attachments.find((attachment) => {
          const attachmentPath = getAttachmentMediaPath(attachment.url)
          return (
            attachmentPath === normalizedMapImagePath ||
            attachmentPath.endsWith(normalizedMapImagePath)
          )
        })
      : undefined) ?? attachments.find((attachment) => attachment.isRouteMap)

  if (!mapAttachment) return attachments

  return [...attachments].sort((a, b) => {
    if (a.id === mapAttachment.id) return -1
    if (b.id === mapAttachment.id) return 1
    return 0
  })
}

// Batched emoji-reaction rollups for a page of statuses, in the shape the
// domain Status carries. Every hydration site uses this so none of them falls
// back to the per-status lookup — that fallback exists for single-status
// routes, not for list paths.
export const buildReactionRollupContext = async (
  db: Db,
  statusIds: string[],
  currentActorId?: string
): Promise<Map<string, StatusReaction[]>> => {
  const context = new Map<string, StatusReaction[]>(
    statusIds.map((statusId) => [statusId, []])
  )
  if (statusIds.length === 0) return context

  const rollups = await getStatusReactionRollups(db, {
    statusIds,
    currentActorId
  })
  for (const rollup of rollups) {
    context.get(rollup.statusId)?.push({
      name: rollup.name,
      count: rollup.count,
      me: rollup.me,
      url: rollup.url,
      static_url: rollup.staticUrl
    })
  }
  return context
}

// The viewer's own like/bookmark state for a page of statuses, batched. Every
// list path that hydrates for a viewer uses this: passing a `currentActorId`
// into per-status hydration without it turns on a like lookup, a bookmark
// lookup and an announce lookup *per row*.
export const buildViewerHydration = async (
  db: Db,
  statusIds: string[],
  currentActorId?: string
): Promise<Pick<
  StatusHydrationContext,
  'likedStatusIds' | 'bookmarkFolderIds' | 'announcedStatusIds'
> | null> => {
  // No viewer means no viewer state to resolve, and the consumer must be left
  // with the fields UNSET — it reads an unset field as "not batched, look this
  // status up individually", which is the correct behaviour for anonymous
  // reads (where the lookup is skipped outright).
  if (!currentActorId) return null

  // A viewer with nothing to look up still gets empty sets rather than null:
  // returning null here would mark the page as un-batched and send every row
  // back to a per-status query.
  const uniqueStatusIds = [...new Set(statusIds)]
  const [bookmarkRows, likeRows, announceRows] =
    uniqueStatusIds.length === 0
      ? [[], [], []]
      : await Promise.all([
          selectInChunks(
            db,
            uniqueStatusIds,
            (chunk) =>
              db
                .selectFrom('bookmarks')
                .select(['statusId', 'folderId'])
                .where('actorId', '=', currentActorId)
                .where('statusId', 'in', chunk)
                .execute(),
            1
          ),
          selectInChunks(
            db,
            uniqueStatusIds,
            (chunk) =>
              db
                .selectFrom('likes')
                .select('statusId')
                .where('actorId', '=', currentActorId)
                .where('statusId', 'in', chunk)
                .execute(),
            1
          ),
          selectInChunks(
            db,
            uniqueStatusIds,
            (chunk) =>
              db
                .selectFrom('statuses')
                .select(['id', 'originalStatusId'])
                .where('type', '=', StatusType.enum.Announce)
                .where('actorId', '=', currentActorId)
                .where('originalStatusId', 'in', chunk)
                .execute(),
            2
          )
        ])
  return {
    bookmarkFolderIds: new Map(
      bookmarkRows.map((row) => [row.statusId, row.folderId ?? null] as const)
    ),
    likedStatusIds: new Set(likeRows.map((row) => row.statusId)),
    announcedStatusIds: new Map(
      announceRows.map(
        (row) => [row.originalStatusId as string, row.id] as const
      )
    )
  }
}

export type HydrationTargets = {
  allStatusIds: Set<string>
  contentStatusIds: Set<string>
  pollStatusIds: Set<string>
  actorIds: Set<string>
  resolvedStatusRows: Map<string, StatusRow | null>
}

// Walks a page of status rows and follows Announce chains (up to
// MAX_ANNOUNCE_RESOLUTION_DEPTH reads), returning all visited status IDs,
// Note/Poll IDs, Poll IDs, unique author actorIds, and resolved rows.
export const collectHydrationTargets = async (
  db: Db,
  statuses: StatusRow[]
): Promise<HydrationTargets> => {
  const allStatusIds = new Set<string>()
  const contentStatusIds = new Set<string>()
  const pollStatusIds = new Set<string>()
  const actorIds = new Set<string>()
  const resolvedStatusRows = new Map<string, StatusRow | null>()
  const seen = new Set<string>()
  let pending = statuses

  for (
    let depth = 0;
    pending.length > 0 && depth <= MAX_ANNOUNCE_RESOLUTION_DEPTH;
    depth += 1
  ) {
    const originalStatusIds: string[] = []
    for (const statusData of pending) {
      if (seen.has(statusData.id)) continue
      seen.add(statusData.id)
      allStatusIds.add(statusData.id)
      resolvedStatusRows.set(statusData.id, statusData)
      if (statusData.actorId) {
        actorIds.add(statusData.actorId)
      }

      if (statusData.type === StatusType.enum.Announce) {
        const originalStatusId = getAnnounceOriginalStatusId(statusData)
        if (originalStatusId) originalStatusIds.push(originalStatusId)
      } else {
        contentStatusIds.add(statusData.id)
        if (statusData.type === StatusType.enum.Poll) {
          pollStatusIds.add(statusData.id)
        }
      }
    }

    if (depth === MAX_ANNOUNCE_RESOLUTION_DEPTH) {
      break
    }

    const missingOriginalStatusIds = [
      ...new Set(originalStatusIds.filter((statusId) => !seen.has(statusId)))
    ]
    if (missingOriginalStatusIds.length === 0) {
      pending = []
      continue
    }

    const fetchedRows = await selectInChunks(
      db,
      missingOriginalStatusIds,
      (chunk) =>
        db.selectFrom('statuses').selectAll().where('id', 'in', chunk).execute()
    )
    const fetchedIds = new Set(fetchedRows.map((row) => row.id))
    for (const statusId of missingOriginalStatusIds) {
      if (!fetchedIds.has(statusId)) {
        resolvedStatusRows.set(statusId, null)
      }
    }
    pending = fetchedRows
  }

  return {
    allStatusIds,
    contentStatusIds,
    pollStatusIds,
    actorIds,
    resolvedStatusRows
  }
}

// The ids of the Notes and Polls a page of rows hydrates: the rows themselves,
// and for an Announce the status it boosts, followed down a chain of boosts
// (up to MAX_ANNOUNCE_RESOLUTION_DEPTH reads).
export const collectHydrationStatusIds = async (
  db: Db,
  statuses: StatusRow[]
): Promise<Set<string>> => {
  const { contentStatusIds } = await collectHydrationTargets(db, statuses)
  return contentStatusIds
}

type StatusQuoteEdgeRow = {
  statusId: string
  quotedStatusId: string
  quotedStatusUrl?: string | null
  quotedActorId?: string | null
  quotedNetwork?: string | null
  quotedBlueskyLabels?: unknown
  state: string
  authorizationUri: string | null
}

const toStatusQuoteEdge = (row: StatusQuoteEdgeRow): StatusQuote => {
  const labels =
    row.quotedNetwork === 'bluesky'
      ? storedBlueskyLabels(row.quotedBlueskyLabels)
      : undefined
  return {
    quotedStatusId: row.quotedStatusId,
    quotedStatusUrl: row.quotedStatusUrl ?? null,
    state: QuoteState.parse(row.state),
    authorizationUri: row.authorizationUri ?? null,
    // Only what the quote card's label moderation reads, and only for a
    // Bluesky post: other quotes keep their shape.
    ...(labels !== undefined
      ? {
          quotedActorId: row.quotedActorId ?? null,
          quotedBlueskyLabels: labels
        }
      : {})
  }
}

const selectStatusQuoteEdges = (db: Db) =>
  db
    .selectFrom('status_quotes')
    .leftJoin('statuses', 'statuses.id', 'status_quotes.quotedStatusId')
    .select([
      'status_quotes.statusId',
      'status_quotes.quotedStatusId',
      'status_quotes.state',
      'status_quotes.authorizationUri',
      'statuses.url as quotedStatusUrl',
      'statuses.actorId as quotedActorId',
      'statuses.network as quotedNetwork',
      'statuses.blueskyLabels as quotedBlueskyLabels'
    ])

// Per-status quote-edge read used when a caller did not pre-batch them into the
// hydration context (mirrors the detected-language fallback).
const getStatusQuoteEdgeForData = async (
  db: Db,
  statusId: string
): Promise<StatusQuote | null> => {
  const row = await selectStatusQuoteEdges(db)
    .where('status_quotes.statusId', '=', statusId)
    .limit(1)
    .executeTakeFirst()
  return row ? toStatusQuoteEdge(row) : null
}

// Batch quote-edge read for a timeline page (avoids one query per status).
export const getStatusQuoteEdges = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, StatusQuote>> => {
  const edges = new Map<string, StatusQuote>()
  const uniqueStatusIds = [...new Set(statusIds)]
  if (uniqueStatusIds.length === 0) return edges
  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    selectStatusQuoteEdges(db)
      .where('status_quotes.statusId', 'in', chunk)
      .execute()
  )
  for (const row of rows) edges.set(row.statusId, toStatusQuoteEdge(row))
  return edges
}

const getRecipientsForStatuses = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, { to: string[]; cc: string[] }>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const recipientsByStatusId = new Map<string, { to: string[]; cc: string[] }>(
    uniqueStatusIds.map((statusId) => [statusId, { to: [], cc: [] }])
  )
  if (uniqueStatusIds.length === 0) return recipientsByStatusId

  // Two bindings for `type in ('to', 'cc')`.
  const rows = await selectInChunks(
    db,
    uniqueStatusIds,
    (chunk) =>
      db
        .selectFrom('recipients')
        .select(['statusId', 'actorId', 'type'])
        .where('statusId', 'in', chunk)
        .where('type', 'in', ['to', 'cc'])
        .execute(),
    2
  )
  for (const row of rows) {
    if (!row.statusId || !row.actorId) continue
    const entry = recipientsByStatusId.get(row.statusId)
    if (!entry) continue
    if (row.type === 'to') {
      entry.to.push(row.actorId)
    } else if (row.type === 'cc') {
      entry.cc.push(row.actorId)
    }
  }
  return recipientsByStatusId
}

const getActorsMapByIds = async (
  db: Db,
  actorIds: string[]
): Promise<Map<string, Actor | null>> => {
  const uniqueActorIds = [...new Set(actorIds)]
  const actorsById = new Map<string, Actor | null>(
    uniqueActorIds.map((actorId) => [actorId, null])
  )
  if (uniqueActorIds.length === 0) return actorsById

  // getActorsFromIds loads 3 counter keys per actor in one IN query, so divide
  // the batch size by 3 to stay under SQLite's 999 binding limit.
  const actorBatchSize = Math.max(1, Math.floor(getWhereInBatchSize(db) / 3))
  for (const chunk of chunkArray(uniqueActorIds, actorBatchSize)) {
    const actors = await getActorsFromIds(db, { ids: chunk })
    for (const actor of actors) {
      actorsById.set(actor.id, actor)
    }
  }
  return actorsById
}

const getStatusInteractionCounters = async (
  db: Db,
  statusIds: string[]
): Promise<{
  totalLikesByStatusId: Map<string, number>
  totalSharesByStatusId: Map<string, number>
}> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const totalLikesByStatusId = new Map<string, number>(
    uniqueStatusIds.map((statusId) => [statusId, 0])
  )
  const totalSharesByStatusId = new Map<string, number>(
    uniqueStatusIds.map((statusId) => [statusId, 0])
  )
  if (uniqueStatusIds.length === 0) {
    return { totalLikesByStatusId, totalSharesByStatusId }
  }

  const counterIds = uniqueStatusIds.flatMap((statusId) => [
    CounterKey.totalLike(statusId),
    CounterKey.totalReblog(statusId)
  ])
  const counterChunks = await Promise.all(
    chunkArray(counterIds, getWhereInBatchSize(db)).map((chunk) =>
      getCounterValues(db, chunk)
    )
  )
  const counterValues = Object.assign({}, ...counterChunks) as Record<
    string,
    number
  >

  for (const statusId of uniqueStatusIds) {
    totalLikesByStatusId.set(
      statusId,
      counterValues[CounterKey.totalLike(statusId)] ?? 0
    )
    totalSharesByStatusId.set(
      statusId,
      counterValues[CounterKey.totalReblog(statusId)] ?? 0
    )
  }
  return { totalLikesByStatusId, totalSharesByStatusId }
}

const toPollChoice = (row: Selectable<PollChoices>): PollChoice =>
  PollChoice.parse({
    ...row,
    // The column is nullable, and an inbound poll stored before options were
    // validated can have no title. It reads as blank: throwing would take down
    // every page and feed that shows the poll or a post in its thread.
    title: row.title ?? '',
    // A NULL timestamp throws here (getCompatibleTime(null)).
    createdAt: getCompatibleTime(row.createdAt as number),
    updatedAt: getCompatibleTime(row.updatedAt as number)
  })

const getPollChoicesForStatuses = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, PollChoice[]>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const choicesByStatusId = new Map<string, PollChoice[]>(
    uniqueStatusIds.map((statusId) => [statusId, []])
  )
  if (uniqueStatusIds.length === 0) return choicesByStatusId

  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    db
      .selectFrom('poll_choices')
      .selectAll()
      .where('statusId', 'in', chunk)
      .orderBy('choiceId', 'asc')
      .execute()
  )
  for (const data of rows) {
    if (!data.statusId) continue
    choicesByStatusId.get(data.statusId)?.push(toPollChoice(data))
  }
  return choicesByStatusId
}

const getPollVotersCountsForStatuses = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, number>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const countsByStatusId = new Map<string, number>(
    uniqueStatusIds.map((statusId) => [statusId, 0])
  )
  if (uniqueStatusIds.length === 0) return countsByStatusId

  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    db
      .selectFrom('poll_voters')
      .select(['statusId', (eb) => eb.fn.countAll().as('count')])
      .where('statusId', 'in', chunk)
      .groupBy('statusId')
      .execute()
  )
  for (const row of rows) {
    if (!row.statusId) continue
    countsByStatusId.set(row.statusId, parseInt(String(row.count ?? '0'), 10))
  }
  return countsByStatusId
}

// The hydration context of a page of rows: recipients, authors, attachments,
// tags, counters, edit histories, fitness files, poll metadata, detected
// languages, quote edges, link previews and reactions of every status the page
// shows, and the viewer's own likes, bookmarks, boosts and poll votes when
// there is a viewer.
export const buildStatusHydrationContext = async (
  db: Db,
  statuses: StatusRow[],
  currentActorId?: string
): Promise<StatusHydrationContext> => {
  const {
    allStatusIds,
    contentStatusIds,
    pollStatusIds,
    actorIds,
    resolvedStatusRows
  } = await collectHydrationTargets(db, statuses)
  const allStatusIdList = [...allStatusIds]
  const contentStatusIdList = [...contentStatusIds]
  const pollStatusIdList = [...pollStatusIds]
  const actorIdList = [...actorIds]
  const hasContentStatusIds = contentStatusIdList.length > 0
  const hasPollStatusIds = pollStatusIdList.length > 0

  // All batched lookups run in one Promise.all rather than sequentially.
  const [
    recipientsByStatusId,
    actorsById,
    attachmentsByStatusId,
    tagsByStatusId,
    interactionCounters,
    editHistoriesByStatusId,
    fitnessFilesByStatusId,
    pollChoicesByStatusId,
    pollVotersCountsByStatusId,
    pollOwnVotesRecord,
    detectedLanguages,
    quoteEdges,
    linkPreviews,
    reactionRollups,
    blueskyCrossposts,
    blueskyPairLinks,
    viewerHydration
  ] = await Promise.all([
    getRecipientsForStatuses(db, allStatusIdList),
    getActorsMapByIds(db, actorIdList),
    hasContentStatusIds
      ? getAttachmentsForStatuses(db, { statusIds: contentStatusIdList })
      : Promise.resolve(new Map<string, Attachment[]>()),
    hasContentStatusIds
      ? getTagsForStatuses(db, { statusIds: contentStatusIdList })
      : Promise.resolve(new Map<string, Tag[]>()),
    hasContentStatusIds
      ? getStatusInteractionCounters(db, contentStatusIdList)
      : Promise.resolve({
          totalLikesByStatusId: new Map<string, number>(),
          totalSharesByStatusId: new Map<string, number>()
        }),
    hasContentStatusIds
      ? getStatusEditHistoriesForStatuses(db, {
          statusIds: contentStatusIdList
        })
      : Promise.resolve(new Map<string, StatusEditRevision[]>()),
    hasContentStatusIds
      ? getStatusFitnessFilesForStatuses(db, contentStatusIdList)
      : Promise.resolve(new Map<string, StatusFitnessFileRow | null>()),
    hasPollStatusIds
      ? getPollChoicesForStatuses(db, pollStatusIdList)
      : Promise.resolve(undefined),
    hasPollStatusIds
      ? getPollVotersCountsForStatuses(db, pollStatusIdList)
      : Promise.resolve(undefined),
    currentActorId && hasPollStatusIds
      ? getActorPollVotesForStatuses(db, {
          statusIds: pollStatusIdList,
          actorId: currentActorId
        })
      : Promise.resolve(undefined),
    hasContentStatusIds
      ? getDetectedLanguages(db, { statusIds: contentStatusIdList })
      : Promise.resolve({}),
    hasContentStatusIds
      ? getStatusQuoteEdges(db, contentStatusIdList)
      : Promise.resolve(new Map<string, StatusQuote>()),
    hasContentStatusIds
      ? getStatusLinkPreviewsForIds(db, contentStatusIdList)
      : Promise.resolve(new Map<string, StatusLinkPreview>()),
    buildReactionRollupContext(db, contentStatusIdList, currentActorId),
    currentActorId && hasContentStatusIds
      ? getBlueskyCrosspostsByStatusIds(db, {
          statusIds: contentStatusIdList,
          actorId: currentActorId
        })
      : Promise.resolve(new Map<string, BlueskyCrosspost>()),
    getBlueskyPairLinks(db, contentStatusIdList, {
      signedIn: Boolean(currentActorId)
    }),
    buildViewerHydration(db, contentStatusIdList, currentActorId)
  ])
  return {
    resolvedStatusRows,
    recipientsByStatusId,
    actorsById,
    attachmentsByStatusId,
    tagsByStatusId,
    totalLikesByStatusId: interactionCounters.totalLikesByStatusId,
    totalSharesByStatusId: interactionCounters.totalSharesByStatusId,
    editHistoriesByStatusId,
    fitnessFilesByStatusId,
    ...(pollChoicesByStatusId ? { pollChoicesByStatusId } : {}),
    ...(pollVotersCountsByStatusId ? { pollVotersCountsByStatusId } : {}),
    ...(pollOwnVotesRecord
      ? { pollOwnVotesByStatusId: new Map(Object.entries(pollOwnVotesRecord)) }
      : {}),
    detectedLanguages,
    quoteEdges,
    linkPreviews,
    reactionRollups,
    blueskyCrossposts,
    blueskyPairLinks,
    ...(viewerHydration ?? {})
  }
}

// The viewer's own Bluesky post while Bluesky may still take its one edit
// (StatusNote.blueskyOwnEdit). Only a post younger than the window is looked
// up, so a page of older posts asks nothing.
const getOwnBlueskyPostEdit = async (
  db: Db,
  {
    statusId,
    statusActorId,
    network,
    createdAt,
    currentActorId
  }: {
    statusId: string
    statusActorId: string
    network: string | null | undefined
    createdAt: number
    currentActorId?: string
  }
) => {
  if (
    !currentActorId ||
    network !== 'bluesky' ||
    !statusActorId.startsWith(BLUESKY_PROFILE_PREFIX) ||
    Date.now() >= createdAt + BLUESKY_EDIT_WINDOW_MS ||
    !isBlueskyEditSendingEnabled()
  ) {
    return null
  }
  const did = statusActorId.slice(BLUESKY_PROFILE_PREFIX.length)
  if (!(await canSendBlueskyPostEdits(db, { actorId: currentActorId, did }))) {
    return null
  }
  const record = await getBlueskyRecordByStatusId(db, { statusId })
  // A reply still being written has no cid yet; a cross-post's copy takes its
  // edit from the post it copies.
  if (!record?.cid) return null
  if (await getBlueskyCrosspostByUri(db, { uri: record.uri })) return null
  const edit = await getBlueskyPostEdit(db, { uri: record.uri })
  return {
    editWindowStart: createdAt,
    editState: edit?.state ?? null,
    // Another holder's reason (a relinked DID) is not this viewer's to see.
    editReason:
      (edit?.state === 'skipped' || edit?.state === 'not_shown') &&
      edit.actorId === currentActorId
        ? (edit.error ?? null)
        : null
  }
}

const getPollChoices = async (db: Db, statusId: string) => {
  const rows = await db
    .selectFrom('poll_choices')
    .selectAll()
    .where('statusId', '=', statusId)
    .orderBy('choiceId', 'asc')
    .execute()
  return rows.map(toPollChoice)
}

const getPollVotersCount = async (
  db: Db,
  statusId: string
): Promise<number> => {
  const result = await db
    .selectFrom('poll_voters')
    .select((eb) => eb.fn.countAll().as('count'))
    .where('statusId', '=', statusId)
    .limit(1)
    .executeTakeFirst()
  return parseInt(String(result?.count ?? '0'), 10)
}

// A status can carry several fitness files (e.g. the same ride merged from two
// devices). Surface the primary one — matching getFitnessFileByStatus —
// instead of an arbitrary first row. The gear name comes along on this same
// query rather than a follow-up lookup — hydration runs per status, so a
// second round trip here is an N+1 across a whole timeline page. Every column
// is table-qualified because both tables carry `deletedAt`/`createdAt`.
const selectStatusFitnessFiles = (db: Db) =>
  db
    .selectFrom('fitness_files')
    // `deletedAt` belongs in the JOIN's ON clause, never the WHERE: as a
    // WHERE it is false for a soft-deleted gear and would drop the whole
    // fitness_files row, taking the entire activity off the status. Here it
    // only withholds the name.
    //
    // Today `deleteFitnessGear` nulls `fitness_files.gearId` in the same
    // transaction, so this never matches a deleted gear anyway — but that
    // coupling is invisible from here, and the sibling reader
    // (`getFitnessGearNamesByIds`) filters too. A future cleanup path that
    // soft-deletes gear without nulling would otherwise leak the name onto
    // every public post that used it.
    .leftJoin('fitness_gears', (join) =>
      join
        .onRef('fitness_files.gearId', '=', 'fitness_gears.id')
        .on('fitness_gears.deletedAt', 'is', null)
    )
    // The recording device is a second gear row on the same status, so it
    // needs an aliased join of its own — the same table twice, with the same
    // `deletedAt` guard and for the same reasons.
    .leftJoin('fitness_gears as device_gears', (join) =>
      join
        .onRef('fitness_files.deviceGearId', '=', 'device_gears.id')
        .on('device_gears.deletedAt', 'is', null)
    )
    .selectAll('fitness_files')
    .select([
      'fitness_gears.name as gearName',
      'device_gears.name as deviceGearName'
    ])
    .where('fitness_files.deletedAt', 'is', null)
    .orderBy('fitness_files.isPrimary', 'desc')
    .orderBy('fitness_files.activityStartTime', 'asc')
    .orderBy('fitness_files.createdAt', 'asc')

const getStatusFitnessFile = (db: Db, statusId: string) =>
  selectStatusFitnessFiles(db)
    .where('fitness_files.statusId', '=', statusId)
    .limit(1)
    .executeTakeFirst()

type StatusFitnessFileRow = NonNullable<
  Awaited<ReturnType<typeof getStatusFitnessFile>>
>

const getStatusFitnessFilesForStatuses = async (
  db: Db,
  statusIds: string[]
): Promise<Map<string, StatusFitnessFileRow | null>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const fitnessFilesByStatusId = new Map<string, StatusFitnessFileRow | null>(
    uniqueStatusIds.map((statusId) => [statusId, null])
  )
  if (uniqueStatusIds.length === 0) return fitnessFilesByStatusId

  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    selectStatusFitnessFiles(db)
      .where('fitness_files.statusId', 'in', chunk)
      .execute()
  )
  for (const row of rows) {
    if (row.statusId && fitnessFilesByStatusId.get(row.statusId) === null) {
      fitnessFilesByStatusId.set(row.statusId, row)
    }
  }
  return fitnessFilesByStatusId
}

export const getStatusWithHydration = async (
  db: Db,
  {
    statusId,
    withReplies,
    currentActorId,
    hydrationContext = {}
  }: GetStatusParams & { hydrationContext?: StatusHydrationContext }
): Promise<Status | null> => {
  const status = await db
    .selectFrom('statuses')
    .selectAll()
    .where('id', '=', statusId)
    .limit(1)
    .executeTakeFirst()
  if (!status) return null

  return hydrateStatusRow(
    db,
    status,
    currentActorId,
    withReplies,
    hydrationContext
  )
}

export const getStatus = (
  db: Db,
  { statusId, withReplies, currentActorId }: GetStatusParams
): Promise<Status | null> =>
  getStatusWithHydration(db, { statusId, currentActorId, withReplies })

// Hydrates a `statuses` row. An Announce is hydrated with the status it boosts
// (null when that is gone); `withReplies` adds the replies to a Note or Poll,
// newest first. The context's pre-batched maps and sets replace the
// per-status lookups they cover.
export const hydrateStatusRow = async (
  db: Db,
  data: StatusRow,
  currentActorId?: string,
  withReplies?: boolean,
  hydrationContext: StatusHydrationContext = {}
): Promise<Status | null> => {
  // No ORDER BY: rows of one status share a timestamp and have random ids, so
  // the order is not guaranteed (it differs between backends and reads).
  // `to` and `cc` are unordered sets; consumers must not rely on it.
  const recipients = (type: 'to' | 'cc') =>
    db
      .selectFrom('recipients')
      .selectAll()
      .where('statusId', '=', data.id)
      .where('type', '=', type)
      .execute()
  const batchedRecipients = hydrationContext.recipientsByStatusId?.get(data.id)
  const [toActorIds, ccActorIds] = batchedRecipients
    ? [batchedRecipients.to, batchedRecipients.cc]
    : await Promise.all([
        recipients('to').then((rows) => rows.map((item) => item.actorId)),
        recipients('cc').then((rows) => rows.map((item) => item.actorId))
      ])

  const resolveActor = (actorId: string | null) =>
    actorId && hydrationContext.actorsById?.has(actorId)
      ? Promise.resolve(hydrationContext.actorsById.get(actorId) ?? null)
      : getActorFromId(db, { id: actorId as string })

  if (data.type === StatusType.enum.Announce) {
    const originalStatusId = getAnnounceOriginalStatusId(data)
    if (!originalStatusId) return null
    const hasBatchedOriginal =
      hydrationContext.resolvedStatusRows?.has(originalStatusId) ?? false
    const originalStatusPromise = hasBatchedOriginal
      ? (() => {
          const originalRow =
            hydrationContext.resolvedStatusRows!.get(originalStatusId)
          return originalRow
            ? hydrateStatusRow(
                db,
                originalRow,
                currentActorId,
                undefined,
                hydrationContext
              )
            : Promise.resolve(null)
        })()
      : getStatusWithHydration(db, {
          statusId: originalStatusId,
          currentActorId,
          hydrationContext
        })
    const [actor, originalStatus] = await Promise.all([
      resolveActor(data.actorId),
      originalStatusPromise
    ])
    if (!originalStatus) return null
    return StatusAnnounce.parse({
      id: data.id,
      publicId: data.publicId ?? null,
      actorId: data.actorId,
      actor: actor ? getStatusActorProfile(actor) : null,
      type: StatusType.enum.Announce,
      to: toActorIds,
      cc: ccActorIds,
      edits: [],
      originalStatus: originalStatus as StatusNote,
      isLocalActor: isLocalAccountActor(actor),
      ...(data.network === 'bluesky' ? { network: 'bluesky' as const } : {}),
      createdAt: getCompatibleTime(data.createdAt as number),
      updatedAt: getCompatibleTime(data.updatedAt as number)
    })
  }

  const [
    attachments,
    tags,
    replyRows,
    actor,
    totalLikes,
    totalShares,
    isActorLikedStatusResult,
    actorBookmark,
    actorAnnounceStatusId,
    edits,
    currentPollChoices,
    fitnessFile,
    detectedLanguage,
    quoteEdge,
    linkPreview,
    reactions,
    blueskyCrosspost,
    blueskyPairLink
  ] = await Promise.all([
    hydrationContext.attachmentsByStatusId?.has(data.id)
      ? (hydrationContext.attachmentsByStatusId.get(data.id) ?? [])
      : getAttachments(db, { statusId: data.id }),
    hydrationContext.tagsByStatusId?.has(data.id)
      ? (hydrationContext.tagsByStatusId.get(data.id) ?? [])
      : getTags(db, { statusId: data.id }),
    withReplies
      ? db
          .selectFrom('statuses')
          .selectAll()
          .where('reply', '=', data.id)
          .orderBy('createdAt', 'desc')
          .execute()
      : Promise.resolve([]),
    resolveActor(data.actorId),
    hydrationContext.totalLikesByStatusId?.has(data.id)
      ? (hydrationContext.totalLikesByStatusId.get(data.id) ?? 0)
      : getCounterValue(db, CounterKey.totalLike(data.id)),
    hydrationContext.totalSharesByStatusId?.has(data.id)
      ? (hydrationContext.totalSharesByStatusId.get(data.id) ?? 0)
      : getCounterValue(db, CounterKey.totalReblog(data.id)),
    currentActorId
      ? hydrationContext.likedStatusIds
        ? hydrationContext.likedStatusIds.has(data.id)
        : isActorLikedStatus(db, {
            statusId: data.id,
            actorId: currentActorId
          })
      : false,
    currentActorId
      ? hydrationContext.bookmarkFolderIds
        ? hydrationContext.bookmarkFolderIds.has(data.id)
          ? {
              folderId: hydrationContext.bookmarkFolderIds.get(data.id) ?? null
            }
          : null
        : getActorBookmark(db, {
            statusId: data.id,
            actorId: currentActorId,
            statusType: data.type as StatusType
          })
      : null,
    currentActorId
      ? hydrationContext.announcedStatusIds
        ? (hydrationContext.announcedStatusIds.get(data.id) ?? null)
        : getActorAnnouncedStatusId(db, {
            originalStatusId: data.id,
            actorId: currentActorId
          })
      : null,
    hydrationContext.editHistoriesByStatusId?.has(data.id)
      ? (hydrationContext.editHistoriesByStatusId.get(data.id) ?? [])
      : getStatusEditHistory(db, { statusId: data.id }),
    data.type === StatusType.enum.Poll
      ? hydrationContext.pollChoicesByStatusId?.has(data.id)
        ? (hydrationContext.pollChoicesByStatusId.get(data.id) ?? [])
        : getPollChoices(db, data.id)
      : Promise.resolve([]),
    hydrationContext.fitnessFilesByStatusId?.has(data.id)
      ? (hydrationContext.fitnessFilesByStatusId.get(data.id) ?? null)
      : getStatusFitnessFile(db, data.id),
    hydrationContext?.detectedLanguages
      ? (hydrationContext.detectedLanguages[data.id] ?? null)
      : getDetectedLanguage(db, { statusId: data.id }),
    // Quote edge: use the pre-batched map when present, otherwise read this
    // status's edge directly (mirrors the detected-language fallback).
    hydrationContext?.quoteEdges
      ? (hydrationContext.quoteEdges.get(data.id) ?? null)
      : getStatusQuoteEdgeForData(db, data.id),
    // Link preview card: the pre-batched map when the page covered this
    // status, otherwise a single lookup (single-status routes).
    hydrationContext?.linkPreviews
      ? (hydrationContext.linkPreviews.get(data.id) ?? null)
      : getStatusLinkPreviewsForIds(db, [data.id]).then(
          (previews) => previews.get(data.id) ?? null
        ),
    // Reaction rollups: the pre-batched map when the page covered this status,
    // otherwise a single lookup (single-status routes). `has` rather than a
    // truthiness check, so a reaction-less status resolves from the batch.
    hydrationContext?.reactionRollups?.has(data.id)
      ? (hydrationContext.reactionRollups.get(data.id) ?? [])
      : getStatusReactionRollups(db, {
          statusIds: [data.id],
          currentActorId
        }).then((rollups) =>
          rollups.map((rollup) => ({
            name: rollup.name,
            count: rollup.count,
            me: rollup.me,
            url: rollup.url,
            static_url: rollup.staticUrl
          }))
        ),
    // The owner's cross-post of this status. Only the author sees it, so it is
    // read only when the viewer is the status's actor; the pre-batched map when
    // the page covered it, otherwise a single lookup.
    currentActorId && currentActorId === data.actorId
      ? hydrationContext?.blueskyCrossposts
        ? (hydrationContext.blueskyCrossposts.get(data.id) ?? null)
        : getBlueskyCrosspostsByStatusIds(db, {
            statusIds: [data.id],
            actorId: currentActorId
          }).then((crossposts) => crossposts.get(data.id) ?? null)
      : null,
    hydrationContext?.blueskyPairLinks
      ? hydrationContext.blueskyPairLinks.get(data.id)
      : getBlueskyPairLinks(db, [data.id], {
          signedIn: Boolean(currentActorId)
        }).then((links) => links.get(data.id))
  ])

  const eligibleReplyRows = replyRows.filter(
    (row) =>
      row.type === StatusType.enum.Note || row.type === StatusType.enum.Poll
  )
  const repliesNote =
    eligibleReplyRows.length > 0
      ? await (async () => {
          const replyHydrationContext = await buildStatusHydrationContext(
            db,
            eligibleReplyRows
          )
          return (
            await Promise.all(
              eligibleReplyRows.map((replyRow) =>
                hydrateStatusRow(
                  db,
                  replyRow,
                  undefined,
                  undefined,
                  replyHydrationContext
                )
              )
            )
          ).filter((item): item is StatusNote => Boolean(item))
        })()
      : []
  const orderedAttachments = sortAttachmentsForFitnessMap(
    attachments,
    fitnessFile
  )

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content = getCompatibleJSON<any>(data.content)
  const editTransitions = getStatusEditTransitions(
    edits,
    {
      text: content.text,
      summary: content.summary ?? null,
      sensitive: content.sensitive ?? false,
      // The revisions leave route maps out, so the current media does too.
      attachments: orderedAttachments.filter(
        (attachment) => !isRouteMapAttachment(attachment)
      ),
      pollOptions:
        data.type === StatusType.enum.Poll
          ? currentPollChoices.map((choice) => choice.title)
          : null,
      available: {
        text: true,
        summary: true,
        sensitive: true,
        attachments: true,
        pollOptions: true
      }
    },
    data.type === StatusType.enum.Poll
  )
  const blueskyOwnEdit = await getOwnBlueskyPostEdit(db, {
    statusId: data.id,
    statusActorId: data.actorId ?? '',
    network: data.network,
    createdAt: getCompatibleTime(data.createdAt as number),
    currentActorId
  })
  // A pending or posting cross-post whose job never finished (the queue
  // dead-lettered it or the worker crashed) reads as failed, so the owner's
  // post menu offers Retry. An active 'posting' attempt shows as 'pending'.
  const staleCrosspost =
    (blueskyCrosspost?.state === 'pending' ||
      blueskyCrosspost?.state === 'posting') &&
    blueskyCrosspost.updatedAt < Date.now() - STALE_CROSSPOST_MS
  const blueskyLabels =
    data.network === 'bluesky'
      ? storedBlueskyLabels(data.blueskyLabels)
      : undefined
  const isLocalActor = isLocalAccountActor(actor)
  const base = {
    id: data.id,
    publicId: data.publicId ?? null,
    url: content.url ?? data.url,
    to: toActorIds,
    cc: ccActorIds,
    actorId: data.actorId,
    actor: actor ? getStatusActorProfile(actor) : null,
    type: data.type,
    text: content.text,
    summary: content.summary,
    sensitive: content.sensitive ?? false,
    language: content.language ?? null,
    detectedLanguage,
    applicationName: data.applicationName ?? null,
    applicationWebsite: data.applicationWebsite ?? null,
    reply: data.reply,
    replies: repliesNote,
    // The quote edge (this status quotes another), when present. Announce rows
    // return earlier and never carry it.
    ...(quoteEdge ? { quote: quoteEdge } : {}),
    // The link preview card, when this status has one. Announce rows return
    // earlier; their card belongs to the status they wrap.
    ...(linkPreview ? { linkPreview } : {}),
    // The owner's cross-post state, present only for the status's own author
    // (null when they have no cross-post row).
    ...(currentActorId && currentActorId === data.actorId
      ? {
          blueskyCrosspost: blueskyCrosspost
            ? {
                state: staleCrosspost
                  ? ('failed' as const)
                  : blueskyCrosspost.state === 'posting'
                    ? ('pending' as const)
                    : blueskyCrosspost.state,
                url: blueskyPostWebUrl(blueskyCrosspost.uri ?? ''),
                error: staleCrosspost
                  ? STALE_CROSSPOST_ERROR
                  : blueskyCrosspost.error,
                editWindowStart:
                  blueskyCrosspost.state === 'posted' &&
                  blueskyCrosspost.editGranted &&
                  isBlueskyEditSendingEnabled()
                    ? blueskyCrosspost.createdAt
                    : null,
                editState: blueskyCrosspost.editState ?? null,
                editReason: blueskyCrosspost.editReason ?? null
              }
            : null
        }
      : {}),
    ...(blueskyOwnEdit ? { blueskyOwnEdit } : {}),
    // Who may quote THIS status, read back from the content blob.
    ...(content.quoteApprovalPolicy
      ? { quoteApprovalPolicy: content.quoteApprovalPolicy }
      : {}),
    // Read back from the content blob: true only on a status created as a
    // hidden local-only record while the account was moved.
    ...(content.createdWhileMoved ? { createdWhileMoved: true } : {}),
    ...(content.createdUnsent ? { createdUnsent: true } : {}),
    ...(content.routeMapUpdateOwed ? { routeMapUpdateOwed: true } : {}),
    totalLikes,
    totalShares,
    reactions,
    isActorLiked: isActorLikedStatusResult,
    isActorBookmarked: Boolean(actorBookmark),
    // The viewer's own private folder, set only for that viewer's filed
    // bookmark (absent otherwise, like the other optional fields).
    ...(actorBookmark?.folderId
      ? { bookmarkFolderId: actorBookmark.folderId }
      : {}),
    actorAnnounceStatusId,
    isLocalActor,
    // Set only on a Bluesky post (absent otherwise, like the other optional
    // fields); `statuses.network` is NULL for ActivityPub.
    ...(data.network === 'bluesky' ? { network: 'bluesky' as const } : {}),
    ...(blueskyLabels ? { blueskyLabels } : {}),
    ...(data.network === 'bluesky' && actor?.account
      ? { blueskyHosted: true }
      : {}),
    // `blueskyCopy` on a grouped pair's fediverse post, `fediverseCopy` on
    // its Bluesky copy.
    ...blueskyPairLink,
    attachments: orderedAttachments,
    tags,
    ...(fitnessFile
      ? {
          fitness: {
            id: fitnessFile.id,
            fileName: fitnessFile.fileName,
            fileType: fitnessFile.fileType,
            mimeType: fitnessFile.mimeType,
            bytes: Number(fitnessFile.bytes),
            url: `/api/v1/fitness-files/${fitnessFile.id}`,
            processingStatus: fitnessFile.processingStatus ?? 'pending',
            // True when the file has sat in `processing` or `pending` long
            // enough that its worker died or its job was lost. Lets clients
            // offer a retry instead of an endless spinner. Computed
            // server-side so the client never does time math (avoids
            // hydration drift).
            processingStuck: isFitnessProcessingStuck(
              {
                processingStatus:
                  fitnessFile.processingStatus as SQLFitnessFile['processingStatus'],
                updatedAt: getCompatibleTime(fitnessFile.updatedAt as number)
              },
              Date.now()
            ),
            // The kind of problem, never the reason — see StatusFitnessFile.
            ...(fitnessFile.mapError
              ? {
                  mapFailure:
                    fitnessFile.mapError === ROUTE_MAP_UPDATE_ERROR
                      ? ('not-sent' as const)
                      : fitnessFile.hasMapData
                        ? ('stale' as const)
                        : ('missing' as const)
                }
              : {}),
            ...(typeof fitnessFile.totalDistanceMeters === 'number'
              ? { totalDistanceMeters: fitnessFile.totalDistanceMeters }
              : null),
            ...(typeof fitnessFile.totalDurationSeconds === 'number'
              ? { totalDurationSeconds: fitnessFile.totalDurationSeconds }
              : null),
            ...(typeof fitnessFile.movingTimeSeconds === 'number'
              ? { movingTimeSeconds: fitnessFile.movingTimeSeconds }
              : null),
            ...(typeof fitnessFile.elevationGainMeters === 'number'
              ? { elevationGainMeters: fitnessFile.elevationGainMeters }
              : null),
            ...(fitnessFile.activityType
              ? { activityType: fitnessFile.activityType }
              : null),
            // The truthiness check is kept (as toFitnessFile keeps it), so an
            // epoch-0 start reads as unset, as it always did on SQLite.
            ...(fitnessFile.activityStartTime
              ? {
                  activityStartTime: getCompatibleTime(
                    fitnessFile.activityStartTime
                  )
                }
              : null),
            hasMapData: Boolean(fitnessFile.hasMapData),
            ...(fitnessFile.description
              ? { description: fitnessFile.description }
              : null),
            ...(fitnessFile.deviceManufacturer
              ? { deviceManufacturer: fitnessFile.deviceManufacturer }
              : null),
            ...(fitnessFile.deviceName
              ? { deviceName: fitnessFile.deviceName }
              : null),
            ...(fitnessFile.sourceUrl
              ? { sourceUrl: fitnessFile.sourceUrl }
              : null),
            gearId: fitnessFile.gearId ?? null,
            gearName: fitnessFile.gearName ?? null,
            deviceGearId: fitnessFile.deviceGearId ?? null,
            deviceGearName: fitnessFile.deviceGearName ?? null,
            ...(typeof fitnessFile.avgPower === 'number'
              ? { avgPower: fitnessFile.avgPower }
              : null),
            ...(typeof fitnessFile.maxPower === 'number'
              ? { maxPower: fitnessFile.maxPower }
              : null),
            ...(typeof fitnessFile.avgHeartRate === 'number'
              ? { avgHeartRate: fitnessFile.avgHeartRate }
              : null),
            ...(typeof fitnessFile.maxHeartRate === 'number'
              ? { maxHeartRate: fitnessFile.maxHeartRate }
              : null),
            ...(typeof fitnessFile.totalWorkKj === 'number'
              ? { totalWorkKj: fitnessFile.totalWorkKj }
              : null),
            ...(fitnessFile.elevationSeries
              ? {
                  elevationSeries: parseElevationSeries(
                    fitnessFile.elevationSeries
                  )
                }
              : null)
          }
        }
      : null),
    createdAt: getCompatibleTime(data.createdAt as number),
    updatedAt: getCompatibleTime(data.updatedAt as number),

    edits: edits.map((item, index) => ({
      text: item.text,
      textAvailable: item.available.text,
      summary: item.summary,
      createdAt: item.createdAt,
      ...editTransitions[index]
    }))
  }
  if (data.type === StatusType.enum.Poll) {
    const batchedOwnVotes =
      currentActorId && hydrationContext.pollOwnVotesByStatusId?.has(data.id)
        ? (hydrationContext.pollOwnVotesByStatusId.get(data.id) ?? [])
        : null
    const [votersCount, voted, ownVotes] = await Promise.all([
      hydrationContext.pollVotersCountsByStatusId?.has(data.id)
        ? (hydrationContext.pollVotersCountsByStatusId.get(data.id) ?? 0)
        : getPollVotersCount(db, data.id),
      currentActorId
        ? batchedOwnVotes !== null
          ? batchedOwnVotes.length > 0
          : hasActorVoted(db, { statusId: data.id, actorId: currentActorId })
        : false,
      currentActorId
        ? batchedOwnVotes !== null
          ? batchedOwnVotes
          : getActorPollVotes(db, {
              statusId: data.id,
              actorId: currentActorId
            })
        : []
    ])
    return StatusPoll.parse({
      ...base,
      choices: currentPollChoices,
      // Coerce to a finite timestamp; guards legacy/corrupt rows where endAt
      // may be missing or a non-numeric value (see coercePollEndAt). Falls
      // back to the status creation time (stable across reads) rather than
      // Date.now() so hydration stays deterministic.
      endAt: coercePollEndAt(content.endAt, base.createdAt),
      pollType: content.pollType ?? 'oneOf',
      hideTotals: content.hideTotals ?? false,
      remoteUpdatedAt: content.remoteUpdatedAt ?? undefined,
      votersCount,
      voted,
      ownVotes
    })
  }

  return StatusNote.parse(base)
}
