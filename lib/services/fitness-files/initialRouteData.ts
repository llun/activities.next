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
 * browser's own fetch. The served payload is capped at
 * `MAX_ROUTE_SAMPLE_POINTS` samples, so a normal activity stays well under it
 * (about 0.5 MB for 1,500 samples with power and heart rate, about 60 KB
 * gzipped); the cap only guards against an unusual file.
 */
export const MAX_INITIAL_ROUTE_DATA_BYTES = 1_000_000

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
    const file = await database.getFitnessFile({ id: fitnessFileId })
    if (
      !file ||
      file.statusId !== statusId ||
      file.processingStatus !== 'completed' ||
      !isParseableFitnessFileType(file.fileType)
    ) {
      return null
    }

    const preParsed = await loadPreParsedRouteData(database, fitnessFileId)
    if (!preParsed) return null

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
