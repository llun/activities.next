// The edit history of a Bluesky post first stored here already edited: its
// earlier versions come from Bluesky's AppView (app.bsky.feed.getPostVersions),
// never from the author's PDS, like every other stored Bluesky post
// (appview.ts). A post stored before its edit gets its history when it is
// refreshed (refreshBlueskyPost) instead.
import type { BlueskyPostVersion } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { BlueskyRequestError } from './agent'
import { appViewGet } from './appview'
import {
  type BlueskyPostView,
  blueskyPostContent,
  optionalString,
  parseBlueskyPostView
} from './records'

// A post takes one edit on Bluesky today; this bounds a future change of that.
const MAX_VERSIONS = 20

/**
 * The versions of `uri` the AppView shows, newest first (the current one
 * included), each checked to be a view of that post; null when the AppView
 * does not have the post, and empty when any version fails that check.
 */
export const getBlueskyPostVersions = async (
  uri: string
): Promise<BlueskyPostView[] | null> => {
  let answer: { versions?: unknown }
  try {
    answer = await appViewGet<{ versions?: unknown }>(
      'app.bsky.feed.getPostVersions',
      { uri }
    )
  } catch (error) {
    if (error instanceof BlueskyRequestError && error.error === 'NotFound') {
      return null
    }
    throw error
  }
  if (!Array.isArray(answer?.versions)) return null
  const views = answer.versions.slice(0, MAX_VERSIONS).map(parseBlueskyPostView)
  // Each version is dated by its neighbour's editedAt, so one dropped entry
  // would pair the rest with the wrong times: take all of them or none.
  if (!views.every((view) => view?.uri === uri)) return []
  return views as BlueskyPostView[]
}

const editedAtOf = (version: BlueskyPostView): number | null => {
  const time = Date.parse(optionalString(version.view.editedAt) ?? '')
  return Number.isFinite(time) ? Math.min(time, Date.now()) : null
}

/**
 * The versions before the one stored as `cid`, oldest first, each superseded
 * at the next version's editedAt. Empty when the AppView does not list `cid`
 * (it changed since) or a newer version has no editedAt to date it by.
 */
export const earlierBlueskyPostVersions = (
  versions: BlueskyPostView[],
  cid: string
): BlueskyPostVersion[] => {
  const index = versions.findIndex((version) => version.cid === cid)
  if (index < 0) return []
  const earlier: BlueskyPostVersion[] = []
  // versions[index] is the stored one; each later entry is an older version
  // replaced by the entry before it.
  for (let older = index + 1; older < versions.length; older++) {
    const supersededAt = editedAtOf(versions[older - 1])
    if (supersededAt === null) return []
    const { text, attachments, sensitive } = blueskyPostContent(versions[older])
    earlier.push({
      text,
      sensitive,
      descriptions: attachments.map(
        (attachment) => attachment.description ?? ''
      ),
      supersededAt
    })
  }
  return earlier.reverse()
}

/**
 * Writes the earlier versions of a stored Bluesky post to its edit history
 * while it is still stored as `cid`. An AppView error is logged and writes
 * nothing, like a post the AppView no longer has.
 */
export const fillBlueskyPostVersions = async (
  database: Database,
  { uri, cid }: { uri: string; cid: string }
): Promise<number> => {
  const stored = await database.getBlueskyRecordByUri({ uri })
  if (!stored || stored.cid !== cid) return 0
  let versions: BlueskyPostView[] | null
  try {
    versions = await getBlueskyPostVersions(uri)
  } catch (error) {
    // Not thrown for the queue to retry: a later store of the post asks again
    // within the hour (postVersionsQueue.ts), so an AppView outage does not
    // pile up retrying jobs for every hour's ask.
    logger.warn({
      message: 'Failed to read the earlier versions of a Bluesky post',
      uri,
      err: toLoggableError(error)
    })
    return 0
  }
  if (!versions) return 0
  const earlier = earlierBlueskyPostVersions(versions, cid)
  if (earlier.length === 0) {
    // The post stays shown as edited with no history; a later store within a
    // day of the edit asks again (postVersionsQueue.ts).
    logger.warn({
      message: 'Bluesky gave no usable earlier versions of an edited post',
      uri,
      versions: versions.length
    })
    return 0
  }
  return database.addBlueskyPostVersions({ uri, cid, versions: earlier })
}
