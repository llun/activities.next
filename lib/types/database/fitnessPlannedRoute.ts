import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

export interface FitnessPlannedRoute {
  id: string
  actorId: string
  name: string
  description?: string
  sport: string
  distanceMeters: number
  elevationGainMeters?: number
  elevationLossMeters?: number
  previewPolyline: string
  route: PlannedRouteDocument
  shareToken?: string
  createdAt: number
  updatedAt: number
}

// The list view: everything except the (large) route document.
export type FitnessPlannedRouteSummary = Omit<FitnessPlannedRoute, 'route'>
