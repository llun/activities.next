import {
  buildElevationProfile,
  getElevationGainLoss
} from '@/lib/fitness/plannedRoute/elevation'
import {
  buildPreviewPolyline,
  getRouteDistanceMeters
} from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

export interface PlannedRouteTotals {
  distanceMeters: number
  elevationGainMeters: number | null
  elevationLossMeters: number | null
  previewPolyline: string
}

const round1 = (value: number) => Math.round(value * 10) / 10

export const computePlannedRouteTotals = (
  doc: PlannedRouteDocument
): PlannedRouteTotals => {
  const gainLoss = getElevationGainLoss(buildElevationProfile(doc))
  return {
    distanceMeters: getRouteDistanceMeters(doc),
    elevationGainMeters: gainLoss ? round1(gainLoss.gainMeters) : null,
    elevationLossMeters: gainLoss ? round1(gainLoss.lossMeters) : null,
    previewPolyline: buildPreviewPolyline(doc)
  }
}
