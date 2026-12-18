import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { headerHost } from '@/lib/services/guards/headerHost'
import { FeedUsernameParams, getFeedActor } from '@/lib/services/rss/feedActor'
import { getProfileRss } from '@/lib/services/rss/feeds'
import { rssResponse } from '@/lib/services/rss/response'
import { apiErrorResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// `/@<username>.rss` and `/users/<username>.rss`, rewritten here by the proxy.
// Anonymous by design: no session is read, so every reader gets the feed a
// signed-out visitor of the profile would.
export const GET = traceApiRoute(
  'getProfileRss',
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
    if (!actor) return apiErrorResponse(404)

    return rssResponse(await getProfileRss(database, actor))
  }
)
