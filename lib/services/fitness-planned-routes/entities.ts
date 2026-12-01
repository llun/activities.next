import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import {
  FitnessPlannedRoute,
  FitnessPlannedRouteSummary
} from '@/lib/types/database/fitnessPlannedRoute'

/** A planned route as its owner's client sees it; `actorId` stays server-side. */
export interface PlannedRouteEntity {
  id: string
  name: string
  description: string | null
  sport: string
  distanceMeters: number
  elevationGainMeters: number | null
  elevationLossMeters: number | null
  previewPolyline: string
  route: PlannedRouteDocument
  shareToken: string | null
  createdAt: number
  updatedAt: number
}

/** A list row: no route document, and only whether a link exists. */
export type PlannedRouteSummaryEntity = Omit<
  PlannedRouteEntity,
  'route' | 'shareToken'
> & { shared: boolean }

const toSummaryFields = (route: FitnessPlannedRouteSummary) => ({
  id: route.id,
  name: route.name,
  description: route.description ?? null,
  sport: route.sport,
  distanceMeters: route.distanceMeters,
  elevationGainMeters: route.elevationGainMeters ?? null,
  elevationLossMeters: route.elevationLossMeters ?? null,
  previewPolyline: route.previewPolyline,
  createdAt: route.createdAt,
  updatedAt: route.updatedAt
})

export const toPlannedRouteEntity = (
  route: FitnessPlannedRoute
): PlannedRouteEntity => ({
  ...toSummaryFields(route),
  route: route.route,
  shareToken: route.shareToken ?? null
})

export const toPlannedRouteSummaryEntity = (
  summary: FitnessPlannedRouteSummary
): PlannedRouteSummaryEntity => ({
  ...toSummaryFields(summary),
  shared: Boolean(summary.shareToken)
})
