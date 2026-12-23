import { buildBaseURL } from '@/lib/config'
import type { Database } from '@/lib/database/types'
import { getLocalDomainScope } from '@/lib/services/domains/localScope'
import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { hasPublicFeeds } from '@/lib/services/rss/feedActor'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import { filterModeratedStatuses } from '@/lib/services/timelines/moderationFilter'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import {
  formatFitnessDistance,
  formatFitnessDuration
} from '@/lib/utils/fitness'
import { getVisibility } from '@/lib/utils/getVisibility'
import {
  getProfileFitnessRssPath,
  getProfileRssPath,
  getTagRssPath
} from '@/lib/utils/rssFeedPaths'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'

import { type RssChannel, type RssItem, renderRss } from './renderRss'
import { type RssStatus, getStatusRssItem, getWebUrl } from './statusItem'

// Mastodon's feed size.
export const RSS_FEED_LIMIT = 20
// How many pages of a hashtag a feed reads past moderated authors before it
// settles for fewer items: an anonymous request must stay bounded.
const MAX_TAG_FEED_BATCHES = 5

// Note or Poll, readable by anyone: the anonymous visitor's rule
// (`isStatusPubliclyReadable`: public or unlisted, never Bluesky, a boost only
// while its original is). Boosts are never feed items.
const isFeedStatus = (status: Status): status is RssStatus =>
  status.type !== StatusType.enum.Announce && isStatusPubliclyReadable(status)

const toItems = (
  statuses: Status[],
  getItem: (status: RssStatus) => RssItem | null
): RssItem[] =>
  statuses.flatMap((status) => {
    if (!isFeedStatus(status)) return []
    const item = getItem(status)
    return item ? [item] : []
  })

const getActorBaseUrl = (actor: Actor) => buildBaseURL(actor.domain)

const getProfileUrl = (actor: Actor) =>
  `${getActorBaseUrl(actor)}/@${encodeURIComponent(actor.username)}`

const getDisplayName = (actor: Actor) => actor.name?.trim() || actor.username

const getHandle = (actor: Actor) => `@${actor.username}@${actor.domain}`

const getChannelImage = (actor: Actor, link: string) => {
  const url = getWebUrl(actor.iconUrl)
  return url ? { url, title: getDisplayName(actor), link } : undefined
}

/**
 * A local profile's feed, as Mastodon's account RSS: the actor's public and
 * unlisted posts — never a boost or a reply to someone else (a reply in the
 * actor's own thread stays, Mastodon's `without_replies`), never followers-only
 * or direct — newest first. The SQL scope is the anonymous one (`publicOnly`)
 * and `isStatusPubliclyReadable` re-checks each row, as every status-serving
 * path pairs the two.
 */
export const getProfileRss = async (
  database: Database,
  actor: Actor
): Promise<string> => {
  const statuses = await database.getActorStatuses({
    actorId: actor.id,
    publicOnly: true,
    excludeReplies: true,
    excludeReblogs: true,
    limit: RSS_FEED_LIMIT
  })
  const link = getProfileUrl(actor)
  const channel: RssChannel = {
    title: getDisplayName(actor),
    description: `Public posts from ${getHandle(actor)}`,
    link,
    selfUrl: `${getActorBaseUrl(actor)}${getProfileRssPath(actor.username)}`,
    image: getChannelImage(actor, link)
  }
  return renderRss(
    channel,
    toItems(statuses, (status) =>
      getStatusRssItem(status, { host: actor.domain })
    )
  )
}

const getFitnessSummary = (status: RssStatus) => {
  const fitness = status.fitness
  if (!fitness) return null
  return [
    getActivityPresentation(fitness.activityType).label,
    formatFitnessDistance(fitness.totalDistanceMeters),
    formatFitnessDuration(fitness.totalDurationSeconds)
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
}

/**
 * The profile's Fitness tab as a feed: the actor's public and unlisted posts
 * that carry a processed fitness activity, newest first. Each item is titled
 * with the activity (type, distance, duration), or with the post's content
 * warning alone when it has one, and links to the activity's page. Only
 * offered while the owner shows the Fitness tab.
 */
export const getProfileFitnessRss = async (
  database: Database,
  actor: Actor
): Promise<string> => {
  const statuses = await database.getActorStatuses({
    actorId: actor.id,
    publicOnly: true,
    excludeReblogs: true,
    onlyFitness: true,
    limit: RSS_FEED_LIMIT
  })
  const link = `${getProfileUrl(actor)}?tab=fitness`
  const channel: RssChannel = {
    title: `${getDisplayName(actor)} · Fitness`,
    description: `Public fitness activities from ${getHandle(actor)}`,
    link,
    selfUrl: `${getActorBaseUrl(actor)}${getProfileFitnessRssPath(actor.username)}`,
    image: getChannelImage(actor, link)
  }
  return renderRss(
    channel,
    toItems(statuses, (status) => {
      const summary = getFitnessSummary(status)
      if (!summary) return null
      // Behind a content warning the activity stays on its page as the post's
      // text does: the item carries the warning alone, as its title too.
      const contentWarning = status.summary?.trim()
      if (contentWarning) {
        return getStatusRssItem(status, {
          host: actor.domain,
          title: contentWarning
        })
      }
      return getStatusRssItem(status, {
        host: actor.domain,
        title: summary,
        descriptionPrefixHtml: `<p>${escapeHtml(summary)}</p>`
      })
    })
  )
}

// Keeps the statuses whose author would have a profile feed (`hasPublicFeeds`:
// not disabled, unconfirmed, deleting or moved, among others), so a post does
// not reach a tag feed from an account whose own feed is a 404. One batched
// actor read per page of statuses: the hashtag query's slim `actor` profile
// does not carry the account or deletion state.
const filterFeedAuthors = async (
  database: Database,
  statuses: Status[]
): Promise<Status[]> => {
  if (statuses.length === 0) return statuses
  const authors = await database.getActorsFromIds({
    ids: statuses.map((status) => status.actorId)
  })
  const allowed = new Set(
    authors.filter((author) => hasPublicFeeds(author)).map(({ id }) => id)
  )
  return statuses.filter((status) => allowed.has(status.actorId))
}

/**
 * A hashtag's feed, as Mastodon's tag RSS: posts by local authors addressed to
 * the public (never unlisted, followers-only or direct) carrying the tag,
 * newest first, without silenced authors (the tag page's public surface) or
 * authors who have no profile feed of their own (`hasPublicFeeds`). `host` is
 * the domain the feed was requested on.
 */
export const getTagRss = async (
  database: Database,
  { tag, host }: { tag: string; host: string }
): Promise<string> => {
  const scope = await getLocalDomainScope(database, host)
  const statuses: Status[] = []
  let maxStatusId: string | undefined
  for (
    let batchIndex = 0;
    batchIndex < MAX_TAG_FEED_BATCHES && statuses.length < RSS_FEED_LIMIT;
    batchIndex++
  ) {
    const batch = await database.getStatusesByHashtag({
      hashtag: tag,
      local: true,
      scope,
      listedOnly: true,
      limit: RSS_FEED_LIMIT,
      maxStatusId
    })
    if (batch.length === 0) break
    const listed = batch.filter(
      (status) =>
        isFeedStatus(status) &&
        getVisibility(status.to, status.cc) === 'public' &&
        status.isLocalActor
    )
    const unmoderated = await filterModeratedStatuses(database, listed, false)
    statuses.push(...(await filterFeedAuthors(database, unmoderated)))
    if (batch.length < RSS_FEED_LIMIT) break
    maxStatusId = batch[batch.length - 1].id
  }

  const baseUrl = buildBaseURL(host)
  const channel: RssChannel = {
    title: `#${tag}`,
    description: `Public posts from #${tag}`,
    link: `${baseUrl}/tags/${encodeURIComponent(tag)}`,
    selfUrl: `${baseUrl}${getTagRssPath(tag)}`
  }
  return renderRss(
    channel,
    toItems(statuses.slice(0, RSS_FEED_LIMIT), (status) =>
      getStatusRssItem(status, { host: status.actor?.domain ?? host })
    )
  )
}
