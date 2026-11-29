// The account's own Bluesky posts as Bluesky statuses here: the copies of its
// cross-posts and, for an account hosted here, every post its repo holds
// (written here or in a Bluesky app). They are stored from the AppView like any
// other Bluesky post, and removed with their fediverse post
// (lib/database/domains/bluesky/nativeCopies.ts has the pair and tombstone
// rules).
import type { BlueskyAccount } from '@/lib/database/domains/blueskyAccount/types'
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { getPublicPosts } from './appview'
import {
  parseAtUri,
  parseBlueskyPostView,
  storeBlueskyPostView
} from './records'

const POST_COLLECTION = 'app.bsky.feed.post'
const PDS_PAGE_SIZE = 100
// How many of the newest own posts each Home sync checks; older ones are the
// operator script's (scripts/maintenance/reconcileBlueskyNativeCopies.ts).
export const RECONCILE_LIMIT = 50

/**
 * The URIs of the account's own posts, newest first: a hosted repo's post
 * records, or an outside link's posted cross-posts of `actorId` (only those
 * posted to the account's current DID). Every one without `limit`.
 */
export const listOwnBlueskyPostUris = async (
  database: Database,
  {
    actorId,
    account,
    limit
  }: {
    actorId: string
    account: Pick<BlueskyAccount, 'did' | 'authType'>
    limit?: number
  }
): Promise<string[]> => {
  if (limit !== undefined && !(limit >= 1)) return []
  if (account.authType !== 'hosted') {
    return database.getPostedBlueskyCrosspostUris({
      actorId,
      did: account.did,
      limit
    })
  }
  const uris: string[] = []
  let cursor: string | undefined
  do {
    const page = await database.listPdsRecords({
      did: account.did,
      collection: POST_COLLECTION,
      cursor,
      limit:
        limit === undefined
          ? PDS_PAGE_SIZE
          : Math.min(limit - uris.length, PDS_PAGE_SIZE)
    })
    for (const record of page.records) {
      uris.push(`at://${account.did}/${POST_COLLECTION}/${record.rkey}`)
    }
    cursor = page.cursor
  } while (cursor && (limit === undefined || uris.length < limit))
  return uris
}

export type MaterializeOutcome = 'stored' | 'not_returned' | 'not_stored'

/**
 * Reads `uris` from the AppView (25 per call) and stores each post it returns.
 * `not_returned`: the AppView did not return it (not indexed yet, deleted);
 * `not_stored`: it could not be stored (tombstoned, an id too long, a failure,
 * which is logged). One post never stops the rest.
 */
export const materializeBlueskyPosts = async (
  database: Database,
  uris: string[]
): Promise<Map<string, MaterializeOutcome>> => {
  const outcomes = new Map<string, MaterializeOutcome>(
    uris.map((uri) => [uri, 'not_returned'])
  )
  if (uris.length === 0) return outcomes
  for (const value of await getPublicPosts(uris)) {
    const post = parseBlueskyPostView(value)
    if (!post || !outcomes.has(post.uri)) continue
    try {
      const statusId = await storeBlueskyPostView(database, post)
      outcomes.set(post.uri, statusId ? 'stored' : 'not_stored')
    } catch (error) {
      logger.warn({
        message: 'Could not store an own Bluesky post',
        uri: post.uri,
        err: toLoggableError(error)
      })
      outcomes.set(post.uri, 'not_stored')
    }
  }
  return outcomes
}

/**
 * Stores the newest own posts of the actor's Bluesky account that are not here
 * yet (nor tombstoned). Run at the end of each Home sync; a post the AppView
 * does not return yet is asked for again on the next one. Never throws: a
 * failure is logged and is not the account's sync error.
 */
export const reconcileOwnBlueskyPosts = async (
  database: Database,
  actor: Actor
): Promise<void> => {
  try {
    const account = await database.getBlueskyAccount({ actorId: actor.id })
    if (!account) return
    const uris = await listOwnBlueskyPostUris(database, {
      actorId: actor.id,
      account,
      limit: RECONCILE_LIMIT
    })
    const missing = await database.getUnstoredBlueskyPostUris({ uris })
    await materializeBlueskyPosts(database, missing)
  } catch (error) {
    logger.warn({
      message: 'Could not store the own Bluesky posts of an account',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}

/**
 * Removes the local Bluesky copy of each posted cross-post of a deleted or
 * narrowed post, under the check the delete job makes before it deletes the
 * remote record: the actor still holds the DID the copy was posted to. After
 * an unlink, a relink or a split the copy is a separate post and stays.
 * Never throws: DeleteBlueskyCrosspostJob removes the copy again after the
 * remote delete.
 */
export const deleteOwnBlueskyNativeCopies = async (
  database: Database,
  {
    actorId,
    crossposts
  }: {
    actorId: string
    crossposts: { state: string; uri: string | null }[]
  }
): Promise<void> => {
  const uris = crossposts.flatMap((crosspost) =>
    crosspost.state === 'posted' && crosspost.uri ? [crosspost.uri] : []
  )
  if (uris.length === 0) return
  try {
    const did = (await database.getBlueskyAccount({ actorId }))?.did
    for (const uri of uris) {
      if (!did || parseAtUri(uri)?.did !== did) continue
      await database.deleteBlueskyNativeCopy({ uri })
    }
  } catch (error) {
    logger.error({
      message: 'Failed to remove the local Bluesky copy of a post',
      actorId,
      err: toLoggableError(error)
    })
  }
}

/**
 * Keeps the stored copies in step with writes a Bluesky app committed to a
 * repo hosted here: a deleted post loses its copy (tombstoned) and, when it was
 * the copy of a fediverse post of the hosting profile, that cross-post row; a
 * post written again is no longer tombstoned. Never throws: the write is
 * committed already.
 */
export const applyRepoWritesToNativeCopies = async (
  database: Database,
  did: string,
  writes: { action: 'create' | 'update' | 'delete'; uri: string }[]
): Promise<void> => {
  const posts = writes.filter(
    (write) => parseAtUri(write.uri)?.collection === POST_COLLECTION
  )
  if (posts.length === 0) return
  try {
    let hostingProfileId: string | null | undefined
    for (const { action, uri } of posts) {
      if (action !== 'delete') {
        await database.clearBlueskyRecordTombstone({ uri })
        continue
      }
      await database.deleteBlueskyNativeCopy({ uri })
      const crosspost = await database.getBlueskyCrosspostByUri({ uri })
      if (!crosspost) continue
      if (hostingProfileId === undefined) {
        const repo = await database.getPdsRepo({ did })
        hostingProfileId = repo
          ? await database.getBlueskyHostingProfileId({ actorId: repo.actorId })
          : null
      }
      if (crosspost.actorId === hostingProfileId) {
        await database.deleteBlueskyCrosspost({ statusId: crosspost.statusId })
      }
    }
  } catch (error) {
    logger.error({
      message: 'Failed to update the stored Bluesky copies after a repo write',
      did,
      err: toLoggableError(error)
    })
  }
}
