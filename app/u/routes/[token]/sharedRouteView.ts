import { computeInitials } from '@/app/u/heatmaps/[token]/sharedHeatmapView'
import { estimatePlannedRouteSeconds } from '@/lib/fitness/plannedRoute/summary'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

export interface SharedRouteOwner {
  name: string
  handle: string
  initials: string
}

/**
 * Everything the public page shows, and nothing else: no route id, no actor
 * id, no timestamps. It crosses into Client Components on an unauthenticated
 * surface, so whatever is on it is published.
 */
export interface SharedRouteView {
  name: string
  description: string | null
  sport: string
  distanceMeters: number
  elevationGainMeters: number | null
  elevationLossMeters: number | null
  /** At the default speed for the sport, never the owner's own. */
  movingSeconds: number | null
  /**
   * The whole line, as the owner planned it, without the waypoints: those are
   * the points the owner clicked before snapping (a home inside a privacy zone
   * can sit there while the snapped legs pass the privacy check).
   */
  doc: PlannedRouteDocument
  owner: SharedRouteOwner
  publicUrl: string
}

interface BuildSharedRouteViewParams {
  route: FitnessPlannedRoute
  owner: { name?: string; username: string; domain: string }
  /** Canonical origin for the public URL (the actor's own domain). */
  origin: string
  token: string
}

/** The public shared route's view model. Pure, so it is unit tested alone. */
export const buildSharedRouteView = ({
  route,
  owner,
  origin,
  token
}: BuildSharedRouteViewParams): SharedRouteView => {
  const ownerName = owner.name?.trim() || owner.username.trim() || 'Athlete'
  return {
    name: route.name,
    description: route.description ?? null,
    sport: route.sport,
    distanceMeters: route.distanceMeters,
    elevationGainMeters: route.elevationGainMeters ?? null,
    elevationLossMeters: route.elevationLossMeters ?? null,
    movingSeconds: estimatePlannedRouteSeconds(
      route.distanceMeters,
      route.sport
    ),
    doc: { ...route.route, waypoints: [] },
    owner: {
      name: ownerName,
      handle: `@${owner.username}@${owner.domain}`,
      initials: computeInitials(ownerName)
    },
    // Drop any trailing slash so a base like `https://host/` can't yield `//`.
    publicUrl: `${origin.replace(/\/+$/, '')}/u/routes/${token}`
  }
}
