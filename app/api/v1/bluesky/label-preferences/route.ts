import { getBlueskyLabelPrefsForViewer } from '@/lib/services/bluesky/labelPreferences'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['GET']

// The answer is per viewer and may be Bluesky's defaults after a failed read,
// so no intermediary may store it.
const NO_STORE_HEADERS: [string, string][] = [
  ['Cache-Control', 'private, no-store']
]

// The web UI's per-viewer label decisions (lib/utils/postModeration.ts) read
// these once per page load. Always answers: defaults when Bluesky does not.
export const GET = traceApiRoute(
  'getBlueskyLabelPreferences',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    const { prefs, fallback } = await getBlueskyLabelPrefsForViewer(
      database,
      currentActor
    )
    return apiResponse({
      req,
      allowedMethods: METHODS,
      data: { prefs, fallback, actorId: currentActor.id },
      additionalHeaders: NO_STORE_HEADERS
    })
  })
)
