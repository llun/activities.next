import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import type {
  FitnessPlannedRoute,
  FitnessPlannedRouteSummary
} from '@/lib/types/database/fitnessPlannedRoute'

export interface CreateFitnessPlannedRouteParams {
  actorId: string
  name: string
  description?: string | null
  sport: string
  distanceMeters: number
  elevationGainMeters?: number | null
  elevationLossMeters?: number | null
  previewPolyline: string
  route: PlannedRouteDocument
  currentTime?: Date
}

// Presence semantics (`'field' in params`): an absent key leaves the column
// alone, an explicit null clears a nullable one.
export interface UpdateFitnessPlannedRouteParams {
  id: string
  actorId: string
  name?: string
  description?: string | null
  sport?: string
  distanceMeters?: number
  elevationGainMeters?: number | null
  elevationLossMeters?: number | null
  previewPolyline?: string
  route?: PlannedRouteDocument
  currentTime?: Date
}

export interface FitnessPlannedRouteDatabase {
  createFitnessPlannedRoute(
    params: CreateFitnessPlannedRouteParams
  ): Promise<FitnessPlannedRoute>
  /** Null when the actor already holds `maxRoutes` routes. */
  createFitnessPlannedRouteWithinLimit(
    params: CreateFitnessPlannedRouteParams & { maxRoutes: number }
  ): Promise<FitnessPlannedRoute | null>
  getFitnessPlannedRoute(params: {
    id: string
    actorId: string
  }): Promise<FitnessPlannedRoute | null>
  getFitnessPlannedRoutesByActor(params: {
    actorId: string
  }): Promise<FitnessPlannedRouteSummary[]>
  countFitnessPlannedRoutes(params: { actorId: string }): Promise<number>
  updateFitnessPlannedRoute(
    params: UpdateFitnessPlannedRouteParams
  ): Promise<FitnessPlannedRoute | null>
  deleteFitnessPlannedRoute(params: {
    id: string
    actorId: string
  }): Promise<boolean>
  setFitnessPlannedRouteShareToken(params: {
    id: string
    actorId: string
    shareToken: string
  }): Promise<boolean>
  clearFitnessPlannedRouteShareToken(params: {
    id: string
    actorId: string
  }): Promise<boolean>
  getFitnessPlannedRouteByShareToken(params: {
    shareToken: string
  }): Promise<FitnessPlannedRoute | null>
}
