import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { getBlueskyOAuthClient } from '@/lib/services/bluesky/client'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getServedAuthority } from '@/lib/utils/host'
import { ERROR_404, apiResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// The atproto OAuth client metadata; its URL is the client_id. The name keeps
// the `-scoped` it had beside the old full-access client: links are bound to it.
export const GET = traceApiRoute(
  'blueskyScopedClientMetadata',
  async (req: NextRequest) => {
    const database = getDatabase()
    const client = database
      ? getBlueskyOAuthClient(
          database,
          // The canonical authority, as sign-in uses: no default port.
          getServedAuthority(headerHost(req.headers)) ?? headerHost(req.headers)
        )
      : null
    if (!client) {
      return apiResponse({
        req,
        allowedMethods: ['GET'],
        data: ERROR_404,
        responseStatusCode: 404
      })
    }
    return apiResponse({
      req,
      allowedMethods: ['GET'],
      data: (await client).clientMetadata,
      additionalHeaders: [['Cache-Control', 'public, max-age=300']]
    })
  }
)
