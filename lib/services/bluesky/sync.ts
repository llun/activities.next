// Pulls the Bluesky Home timeline of an actor's linked account into this
// server: each post and its author are stored as `network = 'bluesky'` rows
// and the post is added to the actor's Home. Run by syncBlueskyHomeJob.
//
// The rows are shared by every user, so the user's PDS only says which posts
// are in that user's Home; what is stored is read from the public AppView
// (./appview), never from the PDS's answer.
import crypto from 'node:crypto'

import type { Database } from '@/lib/database/types'
import { Timeline } from '@/lib/services/timelines/types'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  type BlueskyAgent,
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionChangedError,
  BlueskySessionEndedError,
  getBlueskyAgent
} from './agent'
import { getPublicPosts } from './appview'
import { reconcileOwnBlueskyPosts } from './nativeCopies'
import { syncBlueskyNotifications } from './notifications'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import { refreshBlueskyProfile } from './profiles'
import {
  type BlueskyPostView,
  blueskyActorId,
  blueskyPostId,
  optionalString,
  parseAtUri,
  parseBlueskyPostView,
  storeBlueskyPostView
} from './records'
import {
  type BlueskyModerationPrefs,
  isBlueskyAuthorHidden,
  isBlueskyPostHiddenForViewer,
  readBlueskyModerationPrefs
} from './viewerModeration'

const PAGE_LIMIT = 50
const MAX_PAGES = 3
const POST_COLLECTION = 'app.bsky.feed.post'
const REPOST_REASON = 'app.bsky.feed.defs#reasonRepost'
// One sweep interval: a crashed holder blocks the actor's sync no longer.
const SYNC_LOCK_TTL_MS = 5 * 60 * 1000

// One Home entry as the PDS lists it: the post, and when it was reposted.
type HomeItem = { uri: string; repostedAt?: number }

// The AppView's views of `uris`, keyed by uri; a post it does not return is
// missing.
const readPublicPosts = async (uris: string[]) => {
  const views = new Map<string, BlueskyPostView>()
  if (uris.length === 0) return views
  for (const value of await getPublicPosts(uris)) {
    const post = parseBlueskyPostView(value)
    if (post) views.set(post.uri, post)
  }
  return views
}

const parentUri = (post: BlueskyPostView) => {
  const { reply } = post.record
  if (!isRecord(reply) || !isRecord(reply.parent)) return undefined
  return optionalString(reply.parent.uri)
}

const syncErrorMessage = (error: unknown) => {
  // A hosted account's own state, fixed under "Host my Bluesky account here".
  if (error instanceof BlueskyHostedAccountInactiveError) return error.message
  if (error instanceof BlueskySessionEndedError) {
    return 'Bluesky ended this session.'
  }
  if (error instanceof BlueskyRequestError) {
    return `Bluesky refused the request (${error.status}). Trying again in a few minutes.`
  }
  return 'Home sync failed. Trying again in a few minutes.'
}

/**
 * Stores the newest posts of the actor's Bluesky Home (up to three pages,
 * stopping at a post already in this actor's Home) and adds them to the
 * actor's Home. Records the outcome on the linked account and never throws for
 * a remote failure: Settings shows the error and the next sync tries again.
 * Skips the run while another one for the same actor holds its lock, on any
 * instance. With `home: false` (Home unopened for a while, homeOpened.ts) the
 * Home timeline is left alone and the rest (notifications, the account's own
 * posts and profile) still syncs.
 */
export const syncBlueskyHome = async (
  database: Database,
  actor: Actor,
  { home = true }: { home?: boolean } = {}
): Promise<void> => {
  const lockKey = `bluesky-sync:${crypto.createHash('sha256').update(actor.id).digest('hex')}`
  const lock = await database.acquireImportLock({
    lockKey,
    ttlMs: SYNC_LOCK_TTL_MS
  })
  if (!lock) return
  try {
    await runSync(database, actor, home)
  } finally {
    await database.releaseImportLock({ lockKey, token: lock.token })
  }
}

// Stores one Home entry and adds it to the actor's Home, dropping any boost
// (Announce) of the same post from that Home so the original wins and undoing
// the boost later leaves the post in Home.
const storeHomeItem = async (
  database: Database,
  actor: Actor,
  item: HomeItem,
  post: BlueskyPostView
) => {
  const statusId = await storeBlueskyPostView(database, post)
  if (!statusId) return
  // The Bluesky copy of this actor's own local post goes in like any post:
  // the Bluesky view of Home shows it, and the mixed Home groups it with the
  // local post (dropGroupedBlueskyCopies).
  const status = await database.getStatus({ statusId })
  if (!status) return
  await database.createTimelineStatus({
    actorId: actor.id,
    status,
    timeline: Timeline.MAIN,
    // A repost sits in Home at the time it was reposted.
    ...(item.repostedAt
      ? { createdAt: Math.min(item.repostedAt, Date.now()) }
      : null)
  })
  await database.removeBoostsOfStatusFromHome({
    actorId: actor.id,
    statusId
  })
}

// The account's own stored Bluesky profile (its counts, shown under a merged
// profile's Bluesky view) stays current for viewers who cannot trigger a read.
// Never throws and never becomes the sync error.
const refreshOwnBlueskyProfile = async (database: Database, actor: Actor) => {
  try {
    const account = await database.getBlueskyAccount({ actorId: actor.id })
    if (account) {
      await refreshBlueskyProfile(database, actor, blueskyActorId(account.did))
    }
  } catch (error) {
    logger.warn({
      message: 'Could not refresh the own Bluesky profile of an account',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}

const runSync = async (database: Database, actor: Actor, home: boolean) => {
  try {
    if (!(await isBlueskyAllowed(database))) {
      await database.updateBlueskyAccountSync({
        actorId: actor.id,
        syncError: BLUESKY_NOT_ALLOWED_MESSAGE
      })
      return
    }
    const agent = await getBlueskyAgent(database, actor)
    // No link, or no session to use: Settings already says so.
    if (!agent) return
    const prefs = await readBlueskyModerationPrefs(agent)
    if (home) await syncHomeTimeline(database, actor, agent, prefs)
    const homeSyncedAt = home ? Date.now() : undefined
    let syncError: string | null = null
    try {
      await syncBlueskyNotifications(database, actor, agent, prefs)
    } catch (error) {
      if (error instanceof BlueskySessionChangedError) {
        logger.info({
          message: 'Bluesky notification sync stopped by a relink',
          actorId: actor.id
        })
        return
      }
      if (error instanceof BlueskySessionEndedError) {
        throw error
      }
      syncError =
        'Bluesky notifications could not be read. Trying again in a few minutes.'
      logger.warn({
        message: 'Bluesky notification sync failed',
        actorId: actor.id,
        error: syncError,
        err: toLoggableError(error)
      })
    }
    await database.updateBlueskyAccountSync({
      actorId: actor.id,
      lastSyncedAt: homeSyncedAt,
      syncError
    })
    // Never throws and never becomes the sync error.
    await reconcileOwnBlueskyPosts(database, actor)
    await refreshOwnBlueskyProfile(database, actor)
  } catch (error) {
    // Relinked while this run worked: the new link starts clean and its own
    // sync comes on the next sweep, so leave no error on it.
    if (error instanceof BlueskySessionChangedError) {
      logger.info({
        message: 'Bluesky Home sync stopped by a relink',
        actorId: actor.id
      })
      return
    }
    const syncError = syncErrorMessage(error)
    // Called on the logger: a detached pino method loses `this` and throws.
    logger[error instanceof BlueskySessionEndedError ? 'info' : 'warn']({
      message: 'Bluesky Home sync failed',
      actorId: actor.id,
      error: syncError,
      err: toLoggableError(error)
    })
    await database.updateBlueskyAccountSync({ actorId: actor.id, syncError })
  }
}

// The Home timeline part of a run: reads the newest Home pages from the PDS,
// stores the posts from the public AppView and adds them to the actor's Home.
const syncHomeTimeline = async (
  database: Database,
  actor: Actor,
  agent: BlueskyAgent,
  prefs: BlueskyModerationPrefs | null
) => {
  const items: HomeItem[] = []
  // Posts already in Home on the page where the walk stops that were
  // edited on Bluesky: stored again, so a newer edit is picked up.
  const editedUris = new Set<string>()
  let cursor: string | undefined
  pages: for (let page = 0; page < MAX_PAGES; page++) {
    const response = await agent.get<{ feed?: unknown; cursor?: unknown }>(
      'app.bsky.feed.getTimeline',
      { limit: PAGE_LIMIT, cursor }
    )
    // A PDS may answer more than it was asked for.
    const feed = (Array.isArray(response?.feed) ? response.feed : []).slice(
      0,
      PAGE_LIMIT
    )
    for (const [index, item] of feed.entries()) {
      if (!isRecord(item) || !isRecord(item.post)) continue
      const uri = optionalString(item.post.uri)
      const at = uri ? parseAtUri(uri) : null
      if (!uri || at?.collection !== POST_COLLECTION) continue
      // A repost of an older post says nothing about where the last sync
      // stopped, so only an original post ends the walk. The posts are
      // shared rows (another user's Home, a reply's parent, a profile), so
      // only one already in this actor's Home says this sync got there.
      // A boost (Announce) of a post can enter Home out-of-band (a local
      // repost or a fanned-out boost) before sync reaches older posts, so it
      // does not stop the walk; once sync adds the original post,
      // storeHomeItem removes any boost row of it from this actor's Home.
      const reason = isRecord(item.reason) ? item.reason : null
      const repost = reason?.$type === REPOST_REASON
      if (
        !repost &&
        (await database.isBlueskyPostInHome({
          actorId: actor.id,
          statusId: blueskyPostId(at.did, at.rkey)
        }))
      ) {
        for (const rest of feed.slice(index)) {
          const edited =
            isRecord(rest) && isRecord(rest.post) ? rest.post : null
          const editedUri = optionalString(edited?.uri)
          if (
            editedUri &&
            parseAtUri(editedUri)?.collection === POST_COLLECTION &&
            optionalString(edited?.editedAt)
          ) {
            editedUris.add(editedUri)
          }
        }
        break pages
      }
      if (
        isBlueskyPostHiddenForViewer(item.post, prefs, agent.did) ||
        (repost && isBlueskyAuthorHidden(reason.by))
      )
        continue
      items.push({
        uri,
        repostedAt: repost
          ? Date.parse(optionalString(reason?.indexedAt) ?? '') || undefined
          : undefined
      })
    }
    cursor = optionalString(response?.cursor)
    if (!cursor || feed.length === 0) break
  }

  // A post the AppView does not return (deleted, blocked) is dropped. The
  // parents of replies come from the AppView's own records.
  const views = await readPublicPosts([
    ...items.map((item) => item.uri),
    ...editedUris
  ])
  const parents = await readPublicPosts(
    [...views.values()]
      .map(parentUri)
      .filter((uri): uri is string => !!uri && !views.has(uri))
  )

  // One post that cannot be stored must not cost the rest of the Home.
  // It is never in Home, so the next sync does not stop at it either.
  const skipOnError = async (uri: string, store: () => Promise<unknown>) => {
    try {
      await store()
    } catch (error) {
      logger.warn({
        message: 'Skipped a Bluesky post that could not be stored',
        actorId: actor.id,
        uri,
        err: toLoggableError(error)
      })
    }
  }
  // Oldest first, so Home gets them in the order they were posted.
  for (const item of items.reverse()) {
    const post = views.get(item.uri)
    if (!post) continue
    const parent = parentUri(post)
    const parentView = parent
      ? (views.get(parent) ?? parents.get(parent))
      : undefined
    // The parent is stored like any other, the copy of one of this actor's
    // own posts too: the reply points at it (storeBlueskyPostView).
    if (parentView) {
      await skipOnError(parentView.uri, () =>
        storeBlueskyPostView(database, parentView)
      )
    }
    await skipOnError(item.uri, () =>
      storeHomeItem(database, actor, item, post)
    )
  }
  for (const uri of editedUris) {
    const post = views.get(uri)
    if (post) {
      await skipOnError(uri, () => storeBlueskyPostView(database, post))
    }
  }
}
