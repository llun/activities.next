import { toMediaRowId } from '@/lib/database/domains/media/rows'
import { isOwnerGalleryAudience } from '@/lib/services/gallery/galleryAudience'
import { getGalleryLifers } from '@/lib/services/gallery/galleryQueries'
import { GALLERY_LIFERS_MAX_MEDIA_IDS } from '@/lib/services/gallery/gallerySpecies'
import { resolveGalleryAccount } from '@/lib/services/gallery/resolveGalleryAccount'
import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { Scope } from '@/lib/types/database/operations'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  ERROR_404,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

// The asked media ids as row ids, deduplicated and bounded; one that is not a
// row id can match nothing, so it is dropped.
const readMediaIds = (url: URL) =>
  Array.from(
    new Set(
      [
        ...url.searchParams.getAll('media_ids[]'),
        ...url.searchParams.getAll('media_ids')
      ].flatMap((value) => {
        const id = toMediaRowId(value)
        return id === null ? [] : [String(id)]
      })
    )
  ).slice(0, GALLERY_LIFERS_MAX_MEDIA_IDS)

// GET /api/v1/accounts/:id/gallery/lifers?media_ids[]= — which of the asked
// photos are a Lifer on the account's life list: the first sighting of a
// species, with its number. Posts on this site ask for their own photos; the
// federated post carries nothing. Like the life list, anyone but the owner
// gets no tags unless the owner made the list public (`lifeListHidden`).
export const GET = traceApiRoute(
  'getAccountGalleryLifers',
  OptionalOAuthGuard<Params>(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context

      const { id: encodedAccountId } = await params
      if (!encodedAccountId) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      const resolved = await resolveGalleryAccount({
        database,
        encodedAccountId,
        currentActor
      })
      if (!resolved) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }
      const { owner, audience } = resolved

      if (!isOwnerGalleryAudience(audience)) {
        const settings = await database.getGallerySettings({
          actorId: owner.id
        })
        // Not a 404: every post of the author asks, and a hidden list is the
        // common case, so it is a plain answer the browser need not log.
        if (!settings.lifeListPublic) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { lifers: [], lifeListHidden: true }
          })
        }
      }

      const mediaIds = readMediaIds(new URL(req.url))
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          lifers: await getGalleryLifers({
            database,
            owner,
            audience,
            mediaIds
          })
        }
      })
    },
    // As the life list route: `read:statuses` alone is enough, and the
    // guard's own rejections carry CORS headers.
    {
      errorResponse: corsErrorResponse(CORS_HEADERS),
      matchMode: 'any'
    }
  ),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
