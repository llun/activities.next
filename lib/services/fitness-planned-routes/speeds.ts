import { Database } from '@/lib/database/types'
import { getAverageSpeedsBySport } from '@/lib/fitness/plannedRoute/estimate'
import type { PlannedRouteSport } from '@/lib/fitness/plannedRoute/types'

const SPEED_WINDOW_MS = 28 * 24 * 60 * 60 * 1000

/** The actor's own average speed per sport over the last four weeks. */
export const getPlannedRouteSpeeds = async (
  database: Pick<Database, 'getFitnessActivitySummary'>,
  actorId: string,
  currentTime: number
): Promise<Partial<Record<PlannedRouteSport, number>>> =>
  getAverageSpeedsBySport(
    await database.getFitnessActivitySummary({
      actorId,
      startDate: currentTime - SPEED_WINDOW_MS,
      endDate: currentTime
    })
  )
