import { NextRequest } from 'next/server'

import { decideHeldPost } from '@/lib/services/admin/decideHeldPost'
import { AdminApiGuard } from '@/lib/services/guards/AdminApiGuard'
import { HttpMethod } from '@/lib/utils/http-headers'
import { defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

type Params = { id: string }

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'adminReleaseHeldPost',
  AdminApiGuard<Params>(
    CORS_HEADERS,
    async (req: NextRequest, { database, params, moderator }) =>
      decideHeldPost({
        req,
        database,
        id: (await params).id,
        moderator,
        decision: 'released',
        allowedMethods: CORS_HEADERS
      }),
    { resource: 'reports' }
  )
)
