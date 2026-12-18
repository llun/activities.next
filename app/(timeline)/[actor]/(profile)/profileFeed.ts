import { cache } from 'react'

import { buildBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getFeedActor } from '@/lib/services/rss/feedActor'
import { getProfileRssPath } from '@/lib/utils/rssFeedPaths'

/**
 * The profile's RSS feed address, absolute on the actor's own domain, or null
 * when the profile has no public feed (see `hasPublicFeeds`). Shared by the
 * page's `<link rel="alternate">` and its header icon through React `cache`, so
 * one render resolves the actor once.
 */
export const getProfileFeedUrl = cache(
  async (username: string, domain: string): Promise<string | null> => {
    const database = getDatabase()
    if (!database) return null
    const actor = await getFeedActor(database, { username, domain })
    if (!actor) return null
    return `${buildBaseURL(actor.domain)}${getProfileRssPath(actor.username)}`
  }
)
