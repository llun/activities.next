import type { Selectable } from 'kysely'

import type { FitnessPlannedRoutes } from '@/lib/database/kysely/db'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import type {
  FitnessPlannedRoute,
  FitnessPlannedRouteSummary
} from '@/lib/types/database/fitnessPlannedRoute'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export type PlannedRouteRow = Selectable<FitnessPlannedRoutes>
export type PlannedRouteSummaryRow = Omit<PlannedRouteRow, 'route'>

// The column is JSON text this module wrote, so a value that does not read
// back as a document is corruption. It is logged, and the route reads as empty
// so its owner can still open and delete it.
const parseRouteDocument = (
  id: string,
  value: string
): PlannedRouteDocument => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as PlannedRouteDocument).waypoints) &&
      Array.isArray((parsed as PlannedRouteDocument).legs)
    ) {
      return parsed as PlannedRouteDocument
    }
    throw new Error('The stored value is not a route document')
  } catch (error) {
    logger.error({
      message: 'A planned route document is unreadable',
      routeId: id,
      err: toLoggableError(error)
    })
    return { version: 1, waypoints: [], legs: [] }
  }
}

export const toFitnessPlannedRouteSummary = (
  row: PlannedRouteSummaryRow
): FitnessPlannedRouteSummary => ({
  id: row.id,
  actorId: row.actorId,
  name: row.name,
  description: row.description ?? undefined,
  sport: row.sport,
  distanceMeters: Number(row.distanceMeters),
  elevationGainMeters:
    row.elevationGainMeters === null
      ? undefined
      : Number(row.elevationGainMeters),
  elevationLossMeters:
    row.elevationLossMeters === null
      ? undefined
      : Number(row.elevationLossMeters),
  previewPolyline: row.previewPolyline,
  shareToken: row.shareToken ?? undefined,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
})

export const toFitnessPlannedRoute = (
  row: PlannedRouteRow
): FitnessPlannedRoute => ({
  ...toFitnessPlannedRouteSummary(row),
  route: parseRouteDocument(row.id, row.route)
})
