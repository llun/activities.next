import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { headerHost } from '@/lib/services/guards/headerHost'
import { FeedUsernameParams, getFeedActor } from '@/lib/services/rss/feedActor'
import { getProfileFitnessRss } from '@/lib/services/rss/feeds'
import { rssResponse } from '@/lib/services/rss/response'
import { apiErrorResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// `/@<username>/fitness.rss`, rewritten here by the proxy: the profile's
// Fitness tab as a feed. A profile whose owner hides that tab has no fitness
// feed, the same as a signed-out visitor finds no tab.
export const GET = traceApiRoute(
  'getProfileFitnessRss',
  async (
    req: NextRequest,
    { params }: { params: Promise<{ username: string }> }
  ) => {
    const database = getDatabase()
    if (!database) return apiErrorResponse(500)

    const parsed = FeedUsernameParams.safeParse(await params)
    if (!parsed.success) return apiErrorResponse(404)

    const actor = await getFeedActor(database, {
      username: parsed.data.username,
      domain: headerHost(req.headers)
    })
    if (!actor || actor.showFitness === false) return apiErrorResponse(404)

    return rssResponse(await getProfileFitnessRss(database, actor))
  }
)
