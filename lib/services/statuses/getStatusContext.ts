import { Database } from '@/lib/database/types'
import { getBlueskyAgent } from '@/lib/services/bluesky/agent'
import { hasLinkedAccount } from '@/lib/services/bluesky/profiles'
import {
  BLUESKY_VIEWER_READ_TIMEOUT_MS,
  blueskyPostUriFromStatusId,
  consumeBlueskyViewerModerationRead,
  isBlueskyPostHiddenForViewer,
  isBlueskyReplyDisabled,
  readBlueskyModerationPrefs,
  readBlueskyViewerPosts
} from '@/lib/services/bluesky/viewerModeration'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import {
  filterReadableStatuses,
  getReadableStatus
} from '@/lib/services/statusRouteAccess'
import { filterBlockedStatuses } from '@/lib/services/timelines/blockFilter'
import { filterDomainBlockedStatuses } from '@/lib/services/timelines/domainBlockFilter'
import { filterMutedStatuses } from '@/lib/services/timelines/muteFilter'
import { Actor } from '@/lib/types/domain/actor'
import {
  Status,
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { logger } from '@/lib/utils/logger'
import { isPublicId } from '@/lib/utils/publicId'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export const AUTHENTICATED_CONTEXT_LIMIT = 4096
export const ANONYMOUS_ANCESTORS_LIMIT = 40
export const ANONYMOUS_DESCENDANTS_LIMIT = 60
// Mastodon's ANONYMOUS_DESCENDANTS_DEPTH_LIMIT: a signed-out reader gets the
// replies at most this many levels below the opened status.
export const ANONYMOUS_DESCENDANTS_DEPTH_LIMIT = 20
// The descendant walk steps through replies it may not show (a muted author,
// a followers-only reply) to reach the replies under them, so the descendants
// limit alone does not bound its work. It visits at most this many replies
// per descendant it may return.
export const DESCENDANTS_VISIT_FACTOR = 3
// How many of one status's replies by the opened status's author are read to
// find the next part of the author's self-thread, and how many replies are
// read below the anonymous depth limit to tell whether there are more.
const SCAN_LIMIT = 5
// The descendant walk reads one status's replies in pages that start at
// FIRST_PAGE and double up to MAX_PAGE.
const FIRST_PAGE = 4
const MAX_PAGE = 64

export interface GetStatusContextParams {
  database: Database
  statusId: string
  status?: Status | null
  currentActor?: Actor | null
  ancestorsLimit?: number
  descendantsLimit?: number
  // The opened post's grouped Bluesky copy, already looked up for
  // `blueskyCopy.statusId` (loadBlueskyThreadForStatus); looked up here when
  // absent or for another status.
  blueskyCopy?: { statusId: string; copyId: string | null }
}

export interface StatusContextResult {
  status: Status | null
  ancestors: Status[]
  descendants: Status[]
  hasMoreAncestors: boolean
  hasMoreDescendants: boolean
  // The reference the ancestor walk stopped at because nothing is stored for
  // it, or '' when the chain reached its root, a cycle or the limit. Read
  // before visibility filtering, so a gap above a hidden ancestor is still
  // found. Server-side only (the thread backfill); never serialized.
  missingParentId: string
}

const getReplyTarget = (status: Status): string =>
  status.type === StatusType.enum.Announce ? '' : status.reply

export const getStatusUrl = (status: Status): string => {
  return getOriginalStatus(status).url
}

const statusOrder = (a: Status, b: Status) =>
  a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The descendants of a fediverse post merged with those of its Bluesky copy
 * (walked after the post's own): one list, as one thread. A reply to the copy
 * is returned as a reply to the post (`reply` rewritten in the response only,
 * the shape an unrepaired row is stored in), and a Bluesky copy whose own
 * fediverse post is also in the list is left out, its replies moved under
 * that post. Each top-level reply keeps its subtree behind it, and the
 * top-level replies are in time order.
 */
const mergeCopyReplies = async (
  database: Database,
  status: Status,
  copyId: string,
  collected: Status[]
): Promise<Status[]> => {
  const ids = new Set(collected.map((item) => item.id))
  const alias = new Map<string, string>([[copyId, status.id]])
  for (const pair of await database.getBlueskyPostPairs({
    statusIds: [...ids]
  })) {
    if (
      pair.blueskyStatusId &&
      ids.has(pair.apStatusId) &&
      ids.has(pair.blueskyStatusId)
    ) {
      alias.set(pair.blueskyStatusId, pair.apStatusId)
    }
  }
  const roots = new Set([status.id, getStatusUrl(status)])
  // Each top-level reply's subtree, and the subtree each id is in.
  const blocks: Status[][] = []
  const blockOf = new Map<string, Status[]>()
  for (const item of collected) {
    const target = getReplyTarget(item)
    const reply = alias.get(target) ?? target
    const pairedPost = alias.get(item.id)
    if (pairedPost) {
      // A left-out copy: its replies go with its fediverse post.
      const block = blockOf.get(pairedPost)
      if (block) blockOf.set(item.id, block)
      continue
    }
    const merged = reply === target ? item : ({ ...item, reply } as Status)
    let block = roots.has(reply) ? undefined : blockOf.get(reply)
    // A top-level reply, or one under a reply the viewer may not see.
    if (!block) {
      block = []
      blocks.push(block)
    }
    block.push(merged)
    blockOf.set(item.id, block)
    // A reply may name its parent by url; this only places it in the list.
    const url = getStatusUrl(item)
    if (url && !blockOf.has(url)) blockOf.set(url, block)
  }
  // The walk's own order, (createdAt, id), across both lists.
  return blocks.sort((a, b) => statusOrder(a[0], b[0])).flat()
}

/**
 * Shared thread context service used by both the Mastodon API context route
 * and the native status thread page.
 *
 * Traverses ancestors (root-to-parent) and descendants (depth-first pre-order
 * sorted deterministically by createdAt, id) with access control and cycle
 * protection.
 *
 * Every status is filtered on its own, as Mastodon does: a reply the viewer
 * may not see (unreadable, blocked, muted, or from a domain the viewer
 * blocked) is left out, but the replies under it are still walked and each
 * is returned if the viewer may see it. The walk visits at most
 * `descendantsLimit * DESCENDANTS_VISIT_FACTOR` replies (every reply it reads
 * counts, including one it has already seen), and for a signed-out viewer
 * stops ANONYMOUS_DESCENDANTS_DEPTH_LIMIT levels down.
 *
 * Before the depth-first fill, the opened status's author's own self-thread
 * (each part the earliest visible reply by that author to the previous part)
 * is reserved, so earlier side branches cannot crowd it out of the limit. The
 * reservation decides which statuses are returned, never their order.
 */
export async function getStatusContext({
  database,
  statusId,
  status: initialStatus,
  currentActor,
  ancestorsLimit,
  descendantsLimit,
  blueskyCopy
}: GetStatusContextParams): Promise<StatusContextResult> {
  let status = initialStatus ?? null

  if (!status) {
    const resolvedStatusId = await resolveStatusIdParam(database, statusId)

    status = await getReadableStatus({
      database,
      statusId: resolvedStatusId,
      currentActor: currentActor ?? null
    })

    if (!status && isPublicId(statusId)) {
      const byPublicId = await database.getStatusFromPublicId({
        publicId: statusId,
        currentActorId: currentActor?.id
      })
      if (
        byPublicId &&
        (await canActorReadStatus({
          database,
          status: byPublicId,
          currentActor: currentActor ?? null
        }))
      ) {
        status = byPublicId
      }
    }

    if (!status) {
      const byRawId = await database.getStatus({
        statusId,
        currentActorId: currentActor?.id,
        withReplies: false
      })
      if (
        byRawId &&
        (await canActorReadStatus({
          database,
          status: byRawId,
          currentActor: currentActor ?? null
        }))
      ) {
        status = byRawId
      }
    }
  }

  if (!status || status.type === StatusType.enum.Announce) {
    return {
      status: null,
      ancestors: [],
      descendants: [],
      hasMoreAncestors: false,
      hasMoreDescendants: false,
      missingParentId: ''
    }
  }

  const viewer = currentActor ?? null
  let agentRead: ReturnType<typeof getBlueskyAgent> | undefined
  let prefsRead: ReturnType<typeof readBlueskyModerationPrefs> | undefined
  // null: a successful read that did not return the post to this viewer,
  // which Bluesky does for a block either way (or a deleted post).
  const views = new Map<string, Record<string, unknown> | null>()
  let viewerReadFailed = false
  // One wait for the whole walk, however many batches it reads.
  let viewerReadDeadline: number | undefined
  const markReplyDisabled = (row: Status): Status =>
    row.type === StatusType.enum.Announce
      ? {
          ...row,
          originalStatus: {
            ...getOriginalStatus(row),
            blueskyReplyDisabled: true
          }
        }
      : { ...row, blueskyReplyDisabled: true }
  // The opened status is only marked, never hidden: keepVisible (local mutes
  // and blocks) does not filter it either.
  const moderateBluesky = async (
    rows: Status[],
    hide = true
  ): Promise<Status[]> => {
    if (!currentActor) return rows
    const uriById = new Map<string, string>()
    for (const row of rows) {
      if (!isBlueskyStatus(row)) continue
      const uri = blueskyPostUriFromStatusId(getOriginalStatus(row).id)
      if (uri) uriById.set(row.id, uri)
    }
    if (!uriById.size) return rows
    agentRead ??= hasLinkedAccount(database, currentActor)
      .then(async (linked) =>
        linked &&
        (await consumeBlueskyViewerModerationRead(database, currentActor.id))
          ? getBlueskyAgent(database, currentActor)
          : null
      )
      .catch((error) => {
        logger.warn({
          message: 'Could not prepare the Bluesky viewer reads of a thread',
          actorId: currentActor.id,
          err: toLoggableError(error)
        })
        return null
      })
    const agent = await agentRead
    if (!agent) return rows
    prefsRead ??= readBlueskyModerationPrefs(agent)
    const missing = [...uriById.values()].filter((uri) => !views.has(uri))
    if (missing.length && !viewerReadFailed) {
      viewerReadDeadline ??= Date.now() + BLUESKY_VIEWER_READ_TIMEOUT_MS
      const remaining = viewerReadDeadline - Date.now()
      const found =
        remaining > 0
          ? await readBlueskyViewerPosts(agent, missing, remaining)
          : null
      viewerReadFailed = found === null
      if (found) {
        for (const uri of missing) views.set(uri, found.get(uri) ?? null)
      }
    }
    const prefs = await prefsRead
    return rows.flatMap((row): Status[] => {
      const uri = uriById.get(row.id)
      const view = uri ? views.get(uri) : undefined
      if (view === undefined) return [row]
      if (view === null) return hide ? [] : [markReplyDisabled(row)]
      if (hide && isBlueskyPostHiddenForViewer(view, prefs, agent.did)) {
        return []
      }
      return isBlueskyReplyDisabled(view) ? [markReplyDisabled(row)] : [row]
    })
  }
  const [opened] = await moderateBluesky([status], false)
  // Signed out, each hosted Bluesky author is checked once for the whole walk.
  const hostedBlueskyMemo = new Map<string, Promise<boolean>>()
  // User-level domain blocks, read once for both directions (as the timelines
  // do in getFilteredTimelinePage).
  const blockedDomains = new Set(
    currentActor
      ? (await database.getActorDomainBlocks({ actorId: currentActor.id })).map(
          (block) => block.domain
        )
      : []
  )
  const keepVisible = async (statuses: Status[]): Promise<Status[]> => {
    if (statuses.length === 0) return statuses
    let visible = await filterReadableStatuses({
      database,
      statuses,
      currentActor: viewer,
      hostedBlueskyMemo
    })
    if (currentActor) {
      visible = filterDomainBlockedStatuses(blockedDomains, visible)
      visible = await filterBlockedStatuses(database, currentActor.id, visible)
      visible = await filterMutedStatuses(database, currentActor.id, visible)
    }
    return moderateBluesky(visible)
  }

  const defaultAncestorsLimit = currentActor
    ? AUTHENTICATED_CONTEXT_LIMIT
    : ANONYMOUS_ANCESTORS_LIMIT
  const effectiveAncestorsLimit = ancestorsLimit ?? defaultAncestorsLimit

  const chain: Status[] = []
  const initialStatusUrl = getStatusUrl(status)
  const seenAncestorIds = new Set<string>([status.id])
  if (initialStatusUrl) seenAncestorIds.add(initialStatusUrl)

  const loadParent = async (parentId: string): Promise<Status | null> => {
    const parent = await database.getStatus({
      statusId: parentId,
      withReplies: false,
      currentActorId: currentActor?.id
    })
    if (parent) return parent
    const resolvedParentId = await resolveStatusIdParam(database, parentId)
    if (resolvedParentId === parentId) return null
    return database.getStatus({
      statusId: resolvedParentId,
      withReplies: false,
      currentActorId: currentActor?.id
    })
  }

  let parentId = getReplyTarget(status)
  let missingParentId = ''

  while (parentId && chain.length < effectiveAncestorsLimit) {
    if (seenAncestorIds.has(parentId)) {
      parentId = ''
      break
    }

    const parent = await loadParent(parentId)
    if (!parent) missingParentId = parentId
    if (!parent || seenAncestorIds.has(parent.id)) {
      parentId = ''
      break
    }
    seenAncestorIds.add(parent.id)
    const parentUrl = getStatusUrl(parent)
    if (parentUrl) seenAncestorIds.add(parentUrl)
    seenAncestorIds.add(parentId)

    chain.push(parent)
    parentId = getReplyTarget(parent)
  }

  // The limit cut the chain and the last ancestor names a parent: there is
  // more when that parent exists and is not one already read (a cycle). Its
  // visibility is not checked, so a hidden parent with visible ones above it
  // still counts; this reveals no more than the reply target already does.
  let hasMoreAncestors = false
  if (parentId && !seenAncestorIds.has(parentId)) {
    const next = await loadParent(parentId)
    hasMoreAncestors = Boolean(next && !seenAncestorIds.has(next.id))
  }

  const ancestors = (await keepVisible(chain)).reverse()

  const defaultDescendantsLimit = currentActor
    ? AUTHENTICATED_CONTEXT_LIMIT
    : ANONYMOUS_DESCENDANTS_LIMIT
  const effectiveDescendantsLimit = Math.max(
    0,
    Math.floor(descendantsLimit ?? defaultDescendantsLimit)
  )
  const maxDepth = currentActor
    ? Number.POSITIVE_INFINITY
    : ANONYMOUS_DESCENDANTS_DEPTH_LIMIT
  const visitCap = effectiveDescendantsLimit * DESCENDANTS_VISIT_FACTOR
  // The SQL scope of what the viewer may read; keepVisible is the per-status
  // check on top of it.
  const audience = currentActor
    ? { visibleToActorId: currentActor.id }
    : { publicOnly: true }
  let visitedCount = 0

  // Reserve the author's self-thread: from the opened status, the earliest
  // visible reply by the same author, then the earliest such reply to that
  // one, and so on.
  const reserved: Status[] = []
  const reservedIds = new Set<string>()
  {
    // Ids only, as in the walk below.
    const chainSeen = new Set<string>([status.id])
    let tipId = status.id
    let tipUrl = initialStatusUrl
    // At most one read per part, each of at most SCAN_LIMIT rows; the parts
    // count against the visit budget when the walk below visits them.
    while (
      reserved.length < effectiveDescendantsLimit &&
      reserved.length < maxDepth
    ) {
      const candidates = await database.getStatusReplies({
        statusId: tipId,
        url: tipUrl || undefined,
        ...audience,
        actorId: status.actorId,
        currentActorId: currentActor?.id,
        order: 'asc',
        limit: SCAN_LIMIT
      })
      // Oldest first, in the database's (createdAt, id) order.
      const visible = await keepVisible(candidates)
      const next = visible.find(
        (candidate) =>
          candidate.type !== StatusType.enum.Announce &&
          candidate.actorId === status.actorId &&
          !chainSeen.has(candidate.id)
      )
      if (!next) break
      reserved.push(next)
      reservedIds.add(next.id)
      chainSeen.add(next.id)
      tipId = next.id
      tipUrl = getStatusUrl(next)
    }
  }

  const collected: Status[] = []
  const collectedIds = new Set<string>()
  const othersLimit = effectiveDescendantsLimit - reserved.length
  let othersCollected = 0
  let hasMoreDescendants = false
  let stopped = false
  // Ids only: decides whether a reply was already walked. Never holds urls,
  // which are author-supplied and may equal another status's id.
  const visitedDescendantIds = new Set<string>([status.id])
  // Every id and url already passed to a replies read, so a url several
  // statuses share is read once, not once per status that carries it.
  const queriedReplyKeys = new Set<string>()
  // The keys to read a status's replies by, leaving out any already read.
  const replyKeys = (id: string, url: string) => {
    const keys = [id, url].filter(
      (key, index, all) =>
        Boolean(key) && !queriedReplyKeys.has(key) && all.indexOf(key) === index
    )
    for (const key of keys) queriedReplyKeys.add(key)
    return keys
  }

  const collect = (reply: Status) => {
    collected.push(reply)
    collectedIds.add(reply.id)
  }

  // A page of one status's replies: their refs (to walk) and the ones the
  // viewer may see, hydrated. Nothing here counts against the visit budget;
  // a ref counts when the walk visits it.
  const readRepliesPage = async (
    targetId: string,
    targetUrl: string,
    offset: number,
    limit: number
  ) => {
    // In the database's (createdAt, id) order, which pages rely on.
    const refs = await database.getStatusReplyRefs({
      statusId: targetId,
      url: targetUrl || undefined,
      offset,
      limit
    })
    const visibleById = new Map<string, Status>()
    if (refs.length > 0) {
      const rows = await database.getStatusReplies({
        statusId: targetId,
        url: targetUrl || undefined,
        ...audience,
        statusIds: refs.map((ref) => ref.id),
        currentActorId: currentActor?.id,
        order: 'asc'
      })
      for (const reply of await keepVisible(rows)) {
        visibleById.set(reply.id, reply)
      }
    }
    return { refs, visibleById }
  }

  // Below the anonymous depth limit nothing is returned; read a few replies
  // only to tell whether there is more.
  const probeBelowDepthLimit = async (targetId: string, targetUrl: string) => {
    const rows = await database.getStatusReplies({
      statusId: targetId,
      url: targetUrl || undefined,
      ...audience,
      currentActorId: currentActor?.id,
      order: 'asc',
      limit: SCAN_LIMIT
    })
    const visible = await keepVisible(rows)
    if (visible.some((reply) => !visitedDescendantIds.has(reply.id))) {
      hasMoreDescendants = true
    }
  }

  const walk = async (
    targetId: string,
    targetUrl: string,
    depth: number
  ): Promise<void> => {
    // Pages grow from FIRST_PAGE to MAX_PAGE and never exceed what the visit
    // budget has left (plus one, to see that more exist), so a leaf costs one
    // small read and a wide status does not read rows the walk cannot visit.
    let offset = 0
    let pageSize = FIRST_PAGE
    while (!stopped) {
      const limit = Math.min(
        pageSize,
        MAX_PAGE,
        Math.max(0, visitCap - visitedCount) + 1
      )
      const { refs, visibleById } = await readRepliesPage(
        targetId,
        targetUrl,
        offset,
        limit
      )
      offset += refs.length
      for (const ref of refs) {
        if (stopped) return
        if (visitedCount >= visitCap) {
          // A reply the visit budget does not reach; everything collected so
          // far comes before it in pre-order.
          hasMoreDescendants = true
          stopped = true
          return
        }
        // Every reply read counts, one already walked too (a cycle, or a url
        // two statuses share), so repeats cannot outrun the budget.
        visitedCount++
        if (visitedDescendantIds.has(ref.id)) continue
        visitedDescendantIds.add(ref.id)
        const reply = visibleById.get(ref.id)
        const replyUrl = reply ? getStatusUrl(reply) : ''

        if (reply) {
          if (reservedIds.has(reply.id)) {
            collect(reply)
          } else if (othersCollected < othersLimit) {
            collect(reply)
            othersCollected++
          } else {
            // A visible reply the limit leaves out.
            hasMoreDescendants = true
            stopped = true
            return
          }
        }

        const [key, otherKey = ''] = replyKeys(
          ref.id,
          replyUrl || ref.url || ''
        )
        if (!key) continue
        if (depth + 1 >= maxDepth) {
          if (!hasMoreDescendants) await probeBelowDepthLimit(key, otherKey)
          continue
        }
        await walk(key, otherKey, depth + 1)
      }
      if (refs.length < limit) return
      pageSize *= 2
    }
  }

  // The stored Bluesky copy of the opened post when the two are a grouped
  // pair. Signed in only: Bluesky posts are not shown signed out.
  const copyId =
    !currentActor || isBlueskyStatus(status)
      ? null
      : blueskyCopy?.statusId === status.id
        ? blueskyCopy.copyId
        : ((
            await database.getBlueskyPostPairs({ statusIds: [status.id] })
          ).find((pair) => pair.apStatusId === status.id)?.blueskyStatusId ??
          null)

  if (effectiveDescendantsLimit > 0) {
    const [key, otherKey = ''] = replyKeys(status.id, initialStatusUrl)
    await walk(key, otherKey, 0)
    // The copy's replies are walked as replies of the opened post, on the
    // same budget, after the post's own.
    if (copyId) {
      visitedDescendantIds.add(copyId)
      const ownCount = collected.length
      const [copyKey] = replyKeys(copyId, '')
      if (copyKey) await walk(copyKey, '', 0)
      // Only Bluesky posts answer a Bluesky post: anything else naming the
      // copy as its parent (an ActivityPub note claiming it) stays out.
      for (const item of collected.splice(ownCount)) {
        if (isBlueskyStatus(item)) collected.push(item)
        else collectedIds.delete(item.id)
      }
    }
  }

  // Reserved parts the walk stopped before reaching all come after the point
  // it stopped at, in chain order, which is their pre-order too.
  for (const part of reserved) {
    if (!collectedIds.has(part.id)) collect(part)
  }

  return {
    status: opened,
    ancestors,
    descendants: copyId
      ? await mergeCopyReplies(database, status, copyId, collected)
      : collected,
    hasMoreAncestors,
    hasMoreDescendants,
    missingParentId
  }
}
