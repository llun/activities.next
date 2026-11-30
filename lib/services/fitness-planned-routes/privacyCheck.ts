import { getRoutePoints } from '@/lib/fitness/plannedRoute/geometry'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import {
  FitnessPrivacyLocation,
  isPointInsideAnyPrivacyLocation
} from '@/lib/services/fitness-files/privacy'

/**
 * Whether the route starts or ends inside a privacy location. A shared route
 * shows its whole line, so this is what the owner is warned about first.
 */
export const routeTouchesPrivacyLocation = (
  doc: PlannedRouteDocument,
  locations: FitnessPrivacyLocation[]
): boolean => {
  if (locations.length === 0) return false
  const points = getRoutePoints(doc)
  if (points.length < 2) return false
  return [points[0], points[points.length - 1]].some((point) =>
    isPointInsideAnyPrivacyLocation(point, locations)
  )
}
