import { cache } from 'react'

import { buildBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getFeedActor } from '@/lib/services/rss/feedActor'
import {
  getProfileFitnessRssPath,
  getProfileRssPath
} from '@/lib/utils/rssFeedPaths'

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

/**
 * The RSS address of the profile's fitness activities, or null when there is
 * none to offer: the profile has no public feed, the owner hides the Fitness
 * tab, or no activity is on a post everyone may read.
 */
export const getProfileFitnessFeedUrl = cache(
  async (username: string, domain: string): Promise<string | null> => {
    const database = getDatabase()
    if (!database) return null
    const actor = await getFeedActor(database, { username, domain })
    if (!actor || actor.showFitness === false) return null
    const hasPublicFitness = await database.getActorHasFitnessData({
      actorId: actor.id,
      publicOnly: true
    })
    return hasPublicFitness
      ? `${buildBaseURL(actor.domain)}${getProfileFitnessRssPath(actor.username)}`
      : null
  }
)
