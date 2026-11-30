import type { Selectable } from 'kysely'

import type { FitnessPlannedRoutes } from '@/lib/database/kysely/db'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import type {
  FitnessPlannedRoute,
  FitnessPlannedRouteSummary
} from '@/lib/types/database/fitnessPlannedRoute'

export type PlannedRouteRow = Selectable<FitnessPlannedRoutes>
export type PlannedRouteSummaryRow = Omit<PlannedRouteRow, 'route'>

const EMPTY_DOCUMENT: PlannedRouteDocument = {
  version: 1,
  waypoints: [],
  legs: []
}

// The column is JSON text this module wrote; a value that does not parse back
// to a document maps to an empty one instead of making the row unreadable.
const parseRouteDocument = (value: string): PlannedRouteDocument => {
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
  } catch {
    // fall through
  }
  return { ...EMPTY_DOCUMENT, waypoints: [], legs: [] }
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
  route: parseRouteDocument(row.route)
})
