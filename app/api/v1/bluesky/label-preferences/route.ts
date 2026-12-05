import { getBlueskyLabelPrefsForViewer } from '@/lib/services/bluesky/labelPreferences'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['GET']

// The web UI's per-viewer label decisions (lib/utils/postModeration.ts) read
// these once per page load. Always answers: defaults when Bluesky does not.
export const GET = traceApiRoute(
  'getBlueskyLabelPreferences',
  AuthenticatedGuard(async (req, { currentActor, database }) =>
    apiResponse({
      req,
      allowedMethods: METHODS,
      data: await getBlueskyLabelPrefsForViewer(database, currentActor)
    })
  )
)
