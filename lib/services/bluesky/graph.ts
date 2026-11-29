// A Bluesky account's followers and following, read live from the public
// AppView (./appview) for a signed-in viewer and never copied in: only the
// listed accounts' actor rows are stored (each gets a publicId), as a search
// result's are. The web Followers and Following pages of a merged profile and
// `GET /api/v1/accounts/:id/followers|following` for a Bluesky account use it.
import crypto from 'node:crypto'

import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { resolveEffectivePdsRepoStatus } from '@/lib/services/pds/effectiveStatus'
import { getMovedToHost } from '@/lib/services/pds/moved'
import type { Actor } from '@/lib/types/domain/actor'
import { BLUESKY_DID_PATTERN } from '@/lib/utils/accountHandle'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getPublicGraphPage } from './appview'
import { isBlueskyAllowed } from './policy'
import { hasLinkedAccount } from './profiles'
import { storeBlueskyAuthor } from './records'

export type BlueskyGraphDirection = 'followers' | 'following'

// The author-feed budget's shape (BLUESKY_AUTHOR_FEED_VIEWER_RATE_LIMIT).
export const BLUESKY_GRAPH_VIEWER_RATE_LIMIT = {
  limit: 30,
  windowMs: 15 * 60 * 1000
}
// The web lists' page; the AppView takes at most 100.
export const BLUESKY_GRAPH_PAGE_LIMIT = 50
const MAX_GRAPH_LIMIT = 100

export const blueskyDidOf = (actorId: string) => {
  if (!actorId.startsWith(BLUESKY_PROFILE_PREFIX)) return null
  const did = actorId.slice(BLUESKY_PROFILE_PREFIX.length)
  return BLUESKY_DID_PATTERN.test(did) ? did : null
}

/**
 * Whether `viewer` may have this server read `target`'s lists from Bluesky:
 * a signed-in viewer, on a server that allows Bluesky, when the account is
 * hosted here (its row belongs to an account) and its repo is effectively
 * active, or the viewer has a linked Bluesky account. A hosted account that
 * is suspended, disabled or being deleted (the merged profile included) is
 * never read; one that has moved out to another PDS is read like any account
 * elsewhere (through a linked viewer). A signed-out visitor never reads.
 * Refused, the caller shows what it showed before: the stored rows (API) or
 * the list as unavailable (web).
 */
export const canReadBlueskyGraph = async (
  database: Database,
  viewer: Actor | null,
  target: Actor
): Promise<boolean> => {
  const did = blueskyDidOf(target.id)
  if (!viewer || !did) return false
  if (!target.account) return hasLinkedAccount(database, viewer)
  const [repo, state] = await Promise.all([
    database.getPdsRepo({ did }),
    database.getPdsRepoStatusActor({ did })
  ])
  if (
    !repo ||
    !state ||
    state.suspendedAt != null ||
    state.account?.disabledAt != null ||
    state.deletionStatus
  ) {
    return false
  }
  if (getMovedToHost(repo) !== null) return hasLinkedAccount(database, viewer)
  return (
    resolveEffectivePdsRepoStatus(repo, state) === 'active' &&
    (await isBlueskyAllowed(database))
  )
}

export type BlueskyGraphPage =
  | { status: 'ok'; actorIds: string[]; cursor: string | null }
  | { status: 'rate-limited' }
  | { status: 'unavailable' }

/**
 * One page of `target`'s list, for a viewer `canReadBlueskyGraph` allowed,
 * within the viewer's account's budget of 30 reads per 15 minutes. `actorIds` are the
 * stored rows, in the AppView's order. A failed AppView read is `unavailable`,
 * never an empty page.
 */
export const getBlueskyGraphPage = async (
  database: Database,
  viewer: Actor,
  {
    target,
    direction,
    cursor,
    limit
  }: {
    target: Actor
    direction: BlueskyGraphDirection
    cursor?: string
    limit: number
  }
): Promise<BlueskyGraphPage> => {
  const did = blueskyDidOf(target.id)
  if (!did) return { status: 'unavailable' }
  // Per account, so its profiles share one budget.
  const viewerDigest = crypto
    .createHash('sha256')
    .update(viewer.account?.id ?? viewer.id)
    .digest('hex')
  const budget = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-graph-viewer:${viewerDigest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    ...BLUESKY_GRAPH_VIEWER_RATE_LIMIT
  })
  if (!budget.allowed) return { status: 'rate-limited' }
  let page: Awaited<ReturnType<typeof getPublicGraphPage>>
  try {
    page = await getPublicGraphPage(did, direction, {
      limit: Math.min(Math.max(Math.floor(limit), 1), MAX_GRAPH_LIMIT),
      cursor
    })
  } catch (error) {
    logger.warn({
      message: `Failed to read Bluesky ${direction}`,
      actorId: target.id,
      err: toLoggableError(error)
    })
    return { status: 'unavailable' }
  }
  const actorIds: string[] = []
  for (const profile of page.profiles) {
    const actorId = await storeBlueskyAuthor(database, profile)
    if (actorId) actorIds.push(actorId)
  }
  return { status: 'ok', actorIds, cursor: page.cursor }
}

// The Mastodon `max_id` of a Bluesky list: opaque to the client, it carries
// the DID and direction it was issued for beside the AppView's own cursor, so
// a cursor is never replayed against another account or list.
const CURSOR_PREFIX = 'bsky.'
const MAX_CURSOR_LENGTH = 2048

export const encodeBlueskyGraphCursor = (value: {
  did: string
  direction: BlueskyGraphDirection
  cursor: string
}) =>
  `${CURSOR_PREFIX}${Buffer.from(
    JSON.stringify([value.did, value.direction, value.cursor])
  ).toString('base64url')}`

/** Whether `value` is a Bluesky list cursor (of any list). */
export const isBlueskyGraphCursor = (value: string) =>
  value.startsWith(CURSOR_PREFIX)

/** The AppView cursor in `value`, or null when it was not issued for this list. */
export const decodeBlueskyGraphCursor = (
  value: string,
  expected: { did: string; direction: BlueskyGraphDirection }
): string | null => {
  if (!value.startsWith(CURSOR_PREFIX) || value.length > MAX_CURSOR_LENGTH) {
    return null
  }
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(value.slice(CURSOR_PREFIX.length), 'base64url').toString()
    )
    if (!Array.isArray(decoded) || decoded.length !== 3) return null
    const [did, direction, cursor] = decoded
    return did === expected.did &&
      direction === expected.direction &&
      typeof cursor === 'string' &&
      cursor.length > 0
      ? cursor
      : null
  } catch {
    return null
  }
}
