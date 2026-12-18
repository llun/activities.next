import { Database } from '@/lib/database/types'
import { Status, StatusType } from '@/lib/types/domain/status'
import { getStatusVisibility } from '@/lib/utils/getVisibility'

// Mastodon 5.0's Home filters (`GET /api/v1/timelines/home`, API version 12):
// `exclude_direct`, `exclude_reblogs`, `exclude_quotes`, `exclude_replies`.
export interface HomeExcludeOptions {
  direct: boolean
  reblogs: boolean
  quotes: boolean
  replies: boolean
  // The web Home's Reading switches (Mastodon 5.0's appearance settings): the
  // viewer's id when Show my own posts / Show my own boosts is off.
  ownPostsOf?: string
  ownBoostsOf?: string
}

export const hasHomeExcludes = (options: HomeExcludeOptions) =>
  options.direct ||
  options.reblogs ||
  options.quotes ||
  options.replies ||
  Boolean(options.ownPostsOf) ||
  Boolean(options.ownBoostsOf)

// A reply counts under `exclude_replies` unless it is a thread: a reply to its
// author's own stored status, matched by id or url with the rule the account
// statuses route uses (`sameActorReplyParentMatches`). A parent that is not
// stored here counts as someone else's, so that reply is left out. One query
// for the whole batch.
const getRepliesToOthers = async (database: Database, statuses: Status[]) => {
  const replyIds = statuses
    .filter(
      (status) => status.type !== StatusType.enum.Announce && status.reply
    )
    .map((status) => status.id)
  if (replyIds.length === 0) return new Set<string>()
  const threadIds = new Set(
    await database.getSelfReplyStatusIds({ statusIds: replyIds })
  )
  return new Set(replyIds.filter((id) => !threadIds.has(id)))
}

// The web Home's Reading switches as Home filters, for the viewer: own posts
// shown and own boosts hidden unless the viewer changed them (Mastodon 5.0's
// web defaults). Mastodon apps never get these.
export const getReadingExcludes = (actor: {
  id: string
  readingShowOwnPosts?: boolean
  readingShowOwnBoosts?: boolean
}): Pick<HomeExcludeOptions, 'ownPostsOf' | 'ownBoostsOf'> => ({
  ownPostsOf: actor.readingShowOwnPosts === false ? actor.id : undefined,
  ownBoostsOf: actor.readingShowOwnBoosts === true ? undefined : actor.id
})

export const NO_HOME_EXCLUDES: HomeExcludeOptions = {
  direct: false,
  reblogs: false,
  quotes: false,
  replies: false
}

/**
 * Drops the statuses the Home filters leave out. Each filter looks at the
 * status in the feed: a boost is a reblog (never a reply, quote or direct
 * message, whatever it boosts).
 */
export const applyHomeExcludes = async (
  database: Database,
  options: HomeExcludeOptions,
  statuses: Status[]
): Promise<Status[]> => {
  const repliesToOthers = options.replies
    ? await getRepliesToOthers(database, statuses)
    : new Set<string>()
  const kept: Status[] = []
  for (const status of statuses) {
    const isBoost = status.type === StatusType.enum.Announce
    if (options.reblogs && isBoost) continue
    if (isBoost && status.actorId === options.ownBoostsOf) continue
    if (!isBoost && status.actorId === options.ownPostsOf) continue
    if (
      options.direct &&
      !isBoost &&
      getStatusVisibility(status) === 'direct'
    ) {
      continue
    }
    if (options.quotes && !isBoost && status.quote) continue
    if (repliesToOthers.has(status.id)) continue
    kept.push(status)
  }
  return kept
}
