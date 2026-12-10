import type { InitialRouteData } from '@/lib/client/fitnessRoutes'
import { Database } from '@/lib/database/types'
import {
  loadPreParsedRouteData,
  resolveRouteDataFromPreParsed
} from '@/lib/services/fitness-files/fileRouteDataCache'
import { isParseableFitnessFileType } from '@/lib/services/fitness-files/parseFitnessFile'
import { getFitnessPrivacyLocations } from '@/lib/services/fitness-files/privacy'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Above this many bytes of JSON the page leaves the route data to the
 * browser's own fetch. The route samples are capped at
 * `MAX_ROUTE_SAMPLE_POINTS` (and sent twice, flat and in segments), about
 * 0.5-0.7 MB with the usual sensors; the power, heart-rate, altitude and speed
 * series are not capped and add roughly 70 KB per hour of a 1 Hz recording.
 * This cap lets a ride of up to about 10 hours through.
 */
export const MAX_INITIAL_ROUTE_DATA_BYTES = 1_500_000

interface LoadInitialRouteDataParams {
  fitnessFileId: string
  /** The status whose page is rendering; the file must belong to it. */
  statusId: string
  /** The signed-in viewer's account, for the owner's view of hidden zones. */
  viewerAccountId?: string | null
}

/**
 * The activity page's route data, read from the stored cache only, so the map
 * and charts arrive with the page instead of after a second request. The
 * caller has already decided the viewer may read the status; this resolves the
 * same answer `GET /api/v1/fitness-files/[id]/route-data` would give that
 * viewer (privacy zones trimmed unless the viewer's account owns the file).
 * Returns null on a cache miss or any failure, and the page then fetches it
 * in the browser as before, so nothing is lost.
 */
export const loadInitialRouteData = async (
  database: Database,
  { fitnessFileId, statusId, viewerAccountId }: LoadInitialRouteDataParams
): Promise<InitialRouteData | null> => {
  try {
    // Read together: nothing from the cache is used until the file checks out.
    const [file, preParsed] = await Promise.all([
      database.getFitnessFile({ id: fitnessFileId }),
      loadPreParsedRouteData(database, fitnessFileId)
    ])
    if (
      !file ||
      file.statusId !== statusId ||
      file.processingStatus !== 'completed' ||
      !isParseableFitnessFileType(file.fileType) ||
      !preParsed
    ) {
      return null
    }

    const [fileActor, privacySettings] = await Promise.all([
      database.getActorFromId({ id: file.actorId }),
      database.getFitnessSettings({
        actorId: file.actorId,
        serviceType: 'general'
      })
    ])
    const ownerAccountId = fileActor?.account?.id
    const isOwnerAccount = Boolean(
      viewerAccountId && ownerAccountId === viewerAccountId
    )

    const data = resolveRouteDataFromPreParsed(preParsed, {
      canViewHiddenZone: isOwnerAccount,
      privacyLocations: getFitnessPrivacyLocations(privacySettings)
    })
    if (JSON.stringify(data).length > MAX_INITIAL_ROUTE_DATA_BYTES) {
      return null
    }
    return { fitnessFileId, data }
  } catch (error) {
    // The browser fetch that follows reports its own failure on the page.
    logger.warn({
      message: 'Failed to read the activity route data for the page',
      fitnessFileId,
      err: toLoggableError(error)
    })
    return null
  }
}
