import {
  buildElevationProfile,
  getElevationGainLoss
} from '@/lib/fitness/plannedRoute/elevation'
import {
  buildPreviewPolyline,
  getRouteDistanceMeters,
  roundToTenth
} from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

export interface PlannedRouteTotals {
  distanceMeters: number
  elevationGainMeters: number | null
  elevationLossMeters: number | null
  previewPolyline: string
}

export const computePlannedRouteTotals = (
  doc: PlannedRouteDocument
): PlannedRouteTotals => {
  const gainLoss = getElevationGainLoss(buildElevationProfile(doc))
  return {
    distanceMeters: getRouteDistanceMeters(doc),
    elevationGainMeters: gainLoss ? roundToTenth(gainLoss.gainMeters) : null,
    elevationLossMeters: gainLoss ? roundToTenth(gainLoss.lossMeters) : null,
    previewPolyline: buildPreviewPolyline(doc)
  }
}
