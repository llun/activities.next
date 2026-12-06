import { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import { getBlueskyOAuthClient } from '@/lib/services/bluesky/client'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getServedAuthority } from '@/lib/utils/host'
import { ERROR_404, apiResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// The narrow-scope client's metadata; its URL is that client's client_id.
export const GET = traceApiRoute(
  'blueskyScopedClientMetadata',
  async (req: NextRequest) => {
    const database = getDatabase()
    const client = database
      ? getBlueskyOAuthClient(
          database,
          // The canonical authority, as sign-in uses: no default port.
          getServedAuthority(headerHost(req.headers)) ??
            headerHost(req.headers),
          'scoped'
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
