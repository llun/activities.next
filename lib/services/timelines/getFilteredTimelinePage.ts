import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import { Database } from '@/lib/database/types'
import {
  dropHideMatchesFromStatuses,
  getActiveFilters
} from '@/lib/services/filters/applyFilters'
import { FilterRecordWithStatusPublicIds } from '@/lib/services/mastodon/getMastodonFilter'
import { enrichStatusesAttachments } from '@/lib/services/medias/animationMetadata'
import { filterHiddenReposts } from '@/lib/services/timelines/hiddenRepostFilter'
import {
  HomeExcludeOptions,
  applyHomeExcludes,
  hasHomeExcludes
} from '@/lib/services/timelines/homeExcludeFilter'
import { Timeline, TimelineNetwork } from '@/lib/services/timelines/types'
import { FilterContext } from '@/lib/types/domain/filter'
import { Status } from '@/lib/types/domain/status'

import { filterBlockedStatuses } from './blockFilter'
import { dropGroupedBlueskyCopies } from './blueskyPairGrouping'
import { filterDomainBlockedStatuses } from './domainBlockFilter'
import { filterModeratedStatuses } from './moderationFilter'
import { filterMutedStatuses } from './muteFilter'

// Which timeline surface is being built. `public` surfaces (public/tag/
// federated) hide silenced authors as well as suspended ones; `following`
// surfaces (home/list/direct) keep silenced authors for their followers.
// Suspended authors are always dropped regardless of surface.
export type TimelineSurface = 'public' | 'following'

export const MAX_TIMELINE_LIMIT = 80
export const MAX_BACKFILL_ITERATIONS = 5

export interface FilteredTimelinePage {
  statuses: Status[]
  nextMaxStatusId: string | null
  prevMinStatusId: string | null
  filterRecords?: FilterRecordWithStatusPublicIds[]
}

export const normalizeTimelineLimit = (limit?: number | null) =>
  Number.isSafeInteger(limit) && limit && limit > 0
    ? Math.min(limit, MAX_TIMELINE_LIMIT)
    : PER_PAGE_LIMIT

interface FetchFilteredStatusBatchParams {
  maxStatusId: string | null
  // Set (with maxStatusId null) only in ascending min_id mode; the batch must
  // then come back oldest-first so the loop can walk up toward newer rows.
  minStatusId: string | null
  limit: number
}

interface GetFilteredStatusPageParams {
  database: Database
  actorId?: string
  maxStatusId?: string | null
  // When set, the page is built ascending from this lower-bound cursor (the
  // oldest rows just newer than it) and returned newest-first — Mastodon's
  // adjacent-page min_id. fetchBatch must return oldest-first batches for it.
  minStatusId?: string | null
  limit?: number
  filterContext?: FilterContext
  // Defaults to 'following' — silenced authors stay visible. Public surfaces
  // pass 'public' to additionally hide silenced authors.
  surface?: TimelineSurface
  fetchBatch: (params: FetchFilteredStatusBatchParams) => Promise<Status[]>
  // Drops statuses the caller's own query leaves out (the Home `exclude_*`
  // filters), before the viewer's blocks, mutes and filters run.
  dropStatuses?: (statuses: Status[]) => Promise<Status[]>
  // Which of the given ids this feed holds for the viewer. When set, a
  // fediverse post and its Bluesky copy show once (dropGroupedBlueskyCopies),
  // after the filters below. Only a feed holding both networks passes it.
  feedMemberIds?: (statusIds: string[]) => Promise<Set<string>>
}

export const getFilteredStatusPage = async ({
  database,
  actorId,
  maxStatusId = null,
  minStatusId = null,
  limit = PER_PAGE_LIMIT,
  filterContext,
  surface = 'following',
  fetchBatch,
  dropStatuses,
  feedMemberIds
}: GetFilteredStatusPageParams): Promise<FilteredTimelinePage> => {
  const pageLimit = normalizeTimelineLimit(limit)
  const includeSilenced = surface !== 'public'
  // min_id ascends from its cursor (oldest-first) then reverses to newest-first,
  // returning the page adjacent to the cursor; every other cursor kind backfills
  // DESC (newest-first) from max_id. min_id wins when both are present.
  const ascending = Boolean(minStatusId)
  const statuses: Status[] = []
  let iterations = 0
  let cursor = ascending ? minStatusId : maxStatusId
  let lastScannedStatusId: string | null = null
  let exhausted = false

  const filterRecords = filterContext
    ? await getActiveFilters(database, actorId, filterContext)
    : []

  // User-level domain blocks apply to every batch, so load the viewer's set
  // once per page request (indexed on actorId) and filter in memory next to
  // the block/mute filters.
  const blockedDomains = new Set(
    actorId
      ? (await database.getActorDomainBlocks({ actorId })).map(
          (block) => block.domain
        )
      : []
  )

  const filterBatch = async (batch: Status[]) => {
    const domainFilteredBatch = filterDomainBlockedStatuses(
      blockedDomains,
      dropStatuses ? await dropStatuses(batch) : batch
    )
    const blockFilteredBatch = await filterBlockedStatuses(
      database,
      actorId,
      domainFilteredBatch
    )
    const muteFilteredBatch = await filterMutedStatuses(
      database,
      actorId,
      blockFilteredBatch
    )
    const moderationFilteredBatch = await filterModeratedStatuses(
      database,
      muteFilteredBatch,
      includeSilenced
    )
    return filterRecords.length > 0
      ? dropHideMatchesFromStatuses(moderationFilteredBatch, filterRecords)
      : moderationFilteredBatch
  }

  while (statuses.length < pageLimit && iterations < MAX_BACKFILL_ITERATIONS) {
    iterations++
    const batch = await fetchBatch({
      maxStatusId: ascending ? null : cursor,
      minStatusId: ascending ? cursor : null,
      limit: pageLimit
    })
    if (batch.length === 0) {
      exhausted = true
      break
    }

    const filteredBatch = await filterBatch(batch)
    // Grouping runs after the filters, never before: a copy whose fediverse
    // post was filtered out for this viewer stays. A dropped copy can still
    // be the last scanned row, which is a valid cursor.
    statuses.push(
      ...(feedMemberIds
        ? await dropGroupedBlueskyCopies({
            database,
            actorId,
            statuses: filteredBatch,
            scannedStatusIds: new Set(batch.map((status) => status.id)),
            feedMemberIds,
            filterStatuses: filterBatch
          })
        : filteredBatch)
    )
    cursor = batch[batch.length - 1].id
    lastScannedStatusId = cursor

    if (batch.length < pageLimit) {
      exhausted = true
      break
    }
  }

  const visibleStatuses = statuses.slice(0, pageLimit)

  if (ascending) {
    // Ascending accumulation is oldest-first; the adjacent page is the oldest
    // `pageLimit` visible statuses, returned newest-first. rel=prev (newer)
    // continues above the newest returned; rel=next (older) below the oldest.
    visibleStatuses.reverse()
    await enrichStatusesAttachments(visibleStatuses, database)
    const hasVisible = visibleStatuses.length > 0
    return {
      statuses: visibleStatuses,
      nextMaxStatusId: hasVisible
        ? visibleStatuses[visibleStatuses.length - 1].id
        : null,
      // When a filtered window empties the page but the source isn't exhausted
      // (the backfill cap was hit), keep the client paging UP past the block via
      // the last scanned id — mirroring the DESC branch's lastScannedStatusId
      // fallback, so an all-filtered stretch above the cursor can't dead-stop
      // min_id pagination and silently withhold newer posts.
      prevMinStatusId: hasVisible
        ? visibleStatuses[0].id
        : exhausted
          ? null
          : lastScannedStatusId,
      filterRecords
    }
  }

  const lastVisibleStatusId =
    visibleStatuses.length > 0
      ? visibleStatuses[visibleStatuses.length - 1].id
      : null
  const hasBufferedVisibleStatuses = statuses.length > pageLimit
  let nextMaxStatusId: string | null = null

  if (
    hasBufferedVisibleStatuses ||
    (visibleStatuses.length === pageLimit && !exhausted)
  ) {
    nextMaxStatusId = hasBufferedVisibleStatuses
      ? lastVisibleStatusId
      : (lastScannedStatusId ?? lastVisibleStatusId)
  } else if (!exhausted) {
    nextMaxStatusId = lastScannedStatusId
  }

  await enrichStatusesAttachments(visibleStatuses, database)

  return {
    statuses: visibleStatuses,
    nextMaxStatusId,
    prevMinStatusId: visibleStatuses.length > 0 ? visibleStatuses[0].id : null,
    filterRecords
  }
}

interface GetFilteredTimelinePageParams {
  database: Database
  timeline: Timeline
  actorId: string
  minStatusId?: string | null
  sinceStatusId?: string | null
  maxStatusId?: string | null
  limit?: number
  filterContext?: FilterContext
  // Defaults to 'following'. The federated-public feed served through this
  // wrapper passes 'public' so silenced authors are hidden there too.
  surface?: TimelineSurface
  // The web Home's network choice; absent reads every network (and groups a
  // post with its Bluesky copy).
  network?: TimelineNetwork
  // Mastodon 5.0's Home filters; only the Home feeds take them.
  homeExcludes?: HomeExcludeOptions
}

export const getFilteredTimelinePage = async ({
  database,
  timeline,
  actorId,
  minStatusId = null,
  sinceStatusId = null,
  maxStatusId = null,
  limit = PER_PAGE_LIMIT,
  filterContext,
  surface = 'following',
  network,
  homeExcludes
}: GetFilteredTimelinePageParams): Promise<FilteredTimelinePage> =>
  getFilteredStatusPage({
    database,
    actorId,
    maxStatusId,
    minStatusId,
    limit,
    filterContext,
    surface,
    // Home drops the reposts of accounts followed with reposts hidden, then
    // applies Mastodon 5.0's Home filters when the request sets any.
    dropStatuses:
      timeline === Timeline.MAIN || timeline === Timeline.HOME
        ? async (statuses) => {
            const shown = await filterHiddenReposts(database, actorId, statuses)
            return homeExcludes && hasHomeExcludes(homeExcludes)
              ? applyHomeExcludes(database, homeExcludes, shown)
              : shown
          }
        : undefined,
    // Only the one mixed Home groups pairs: a network view shows its own copy.
    feedMemberIds:
      (timeline === Timeline.MAIN || timeline === Timeline.HOME) && !network
        ? async (statusIds) =>
            new Set(
              await database.getHomeTimelineStatusIds({ actorId, statusIds })
            )
        : undefined,
    fetchBatch: async ({
      maxStatusId: descCursor,
      minStatusId: ascCursor,
      limit: batchLimit
    }) => {
      if (ascCursor !== null) {
        // min_id (adjacent-page) mode: getTimeline returns the oldest window
        // above the cursor newest-first; reverse it to oldest-first so the
        // ascending backfill loop can walk up toward newer rows.
        const rows = await database.getTimeline({
          timeline,
          actorId,
          minStatusId: ascCursor,
          maxStatusId: null,
          limit: batchLimit,
          network
        })
        return rows.reverse()
      }
      // since_id / max_id / no cursor: backfill DESC (newest-first) with
      // since_id as the lower bound.
      return database.getTimeline({
        timeline,
        actorId,
        sinceStatusId,
        maxStatusId: descCursor,
        limit: batchLimit,
        network
      })
    }
  })
