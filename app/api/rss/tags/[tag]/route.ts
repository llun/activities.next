import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getTagRss } from '@/lib/services/rss/feeds'
import { rssResponse } from '@/lib/services/rss/response'
import { apiErrorResponse } from '@/lib/utils/response'
import {
  MAX_ENCODED_HASHTAG_PARAM_LENGTH,
  getHashtagPageName
} from '@/lib/utils/text/mastodonHashtag'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// The names the tag page renders; any other name is a 404 there and here.
const Params = z.object({
  tag: z.string().max(MAX_ENCODED_HASHTAG_PARAM_LENGTH)
})

// `/tags/<tag>.rss`, rewritten here by the proxy. Anonymous by design: no
// session is read.
export const GET = traceApiRoute(
  'getTagRss',
  async (
    req: NextRequest,
    { params }: { params: Promise<{ tag: string }> }
  ) => {
    const database = getDatabase()
    if (!database) return apiErrorResponse(500)

    const parsed = Params.safeParse(await params)
    const tag = parsed.success ? getHashtagPageName(parsed.data.tag) : null
    if (!tag) return apiErrorResponse(404)

    return rssResponse(
      await getTagRss(database, {
        tag,
        host: headerHost(req.headers)
      })
    )
  }
)
