import { OWNER_GALLERY_AUDIENCE } from '@/lib/services/gallery/galleryAudience'
import { getGalleryLifeList } from '@/lib/services/gallery/galleryQueries'
import { toLifeListCsv } from '@/lib/services/gallery/lifeListCsv'
import {
  parseLifeListFilter,
  toLifeListCsvFileName
} from '@/lib/services/gallery/lifeListFilter'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

// GET /api/v1/gallery/life-list/export?year=&country= — the signed-in owner's
// Life list as CSV, following the Year and Country picked on the page.
export const GET = traceApiRoute(
  'exportGalleryLifeList',
  AuthenticatedGuard(async (req, { database, currentActor }) => {
    const searchParams = new URL(req.url).searchParams
    const filter = parseLifeListFilter({
      year: searchParams.get('year'),
      country: searchParams.get('country')
    })
    const data = await getGalleryLifeList({
      database,
      owner: currentActor,
      audience: OWNER_GALLERY_AUDIENCE,
      filter
    })
    return new Response(toLifeListCsv(data), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${toLifeListCsvFileName(filter)}"`,
        'Cache-Control': 'no-store'
      }
    })
  })
)
