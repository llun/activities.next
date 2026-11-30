'use client'

import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import { FC, useMemo } from 'react'

import { PlannedRouteElevationChart } from '@/lib/components/fitness/PlannedRouteElevationChart'
import { PlannedRouteMapView } from '@/lib/components/fitness/PlannedRouteMapView'
import type {
  PlannedRouteMapLine,
  PlannedRouteMapMarker
} from '@/lib/components/fitness/plannedRouteMapTypes'
import { ResizableMapContainer } from '@/lib/components/map/ResizableMapContainer'
import { Frame } from '@/lib/components/surface/Frame'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import {
  buildElevationProfile,
  getSmoothedElevationProfile
} from '@/lib/fitness/plannedRoute/elevation'
import { decodeLeg, getRoutePoints } from '@/lib/fitness/plannedRoute/geometry'
import { formatPlannedRouteSeconds } from '@/lib/fitness/plannedRoute/summary'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import { cn } from '@/lib/utils'
import {
  formatFitnessDistance,
  formatFitnessElevation
} from '@/lib/utils/fitness'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

interface Props {
  name: string
  doc: PlannedRouteDocument
  mapProvider: PublicMapProvider
  distanceMeters: number
  elevationGainMeters: number | null
  elevationLossMeters: number | null
  movingSeconds: number | null
}

const formatElevation = (meters: number | null) =>
  meters === null ? null : formatFitnessElevation(meters, { fallback: '0 m' })

/**
 * A saved route read-only, in one frame: the whole line on the map, its totals
 * as a band, and its elevation profile. The owner's page and the public shared
 * page draw the same thing.
 */
export const PlannedRouteOverview: FC<Props> = ({
  name,
  doc,
  mapProvider,
  distanceMeters,
  elevationGainMeters,
  elevationLossMeters,
  movingSeconds
}) => {
  const { lines, markers, profile } = useMemo(() => {
    const lines: PlannedRouteMapLine[] = doc.legs.flatMap((leg, index) => {
      const points = decodeLeg(leg)
      return points
        ? [
            {
              key: String(index),
              points: points.map(({ lat, lng }) => ({ lat, lng })),
              style: 'solid' as const
            }
          ]
        : []
    })
    const routePoints = getRoutePoints(doc)
    const first = routePoints[0]
    const last = routePoints[routePoints.length - 1]
    const markers: PlannedRouteMapMarker[] =
      first && last
        ? [
            { lat: first.lat, lng: first.lng, role: 'start' },
            { lat: last.lat, lng: last.lng, role: 'end' }
          ]
        : []
    return {
      lines,
      markers,
      profile: getSmoothedElevationProfile(buildElevationProfile(doc))
    }
  }, [doc])
  const hasChart = profile.length >= 2

  return (
    <Frame className="overflow-hidden">
      <ResizableMapContainer
        defaultHeight={420}
        minHeight={240}
        maxHeight={800}
      >
        <PlannedRouteMapView
          mapProvider={mapProvider}
          lines={lines}
          markers={markers}
          ariaLabel={`Map of ${name}`}
          className="h-full w-full"
        />
      </ResizableMapContainer>
      {/* The band strip has no frame of its own: the hairlines above and below
          it divide this frame. */}
      <StatStrip
        variant="band"
        columns={4}
        className={cn('border-t', hasChart && 'border-b')}
      >
        <StatCell
          label="Distance"
          icon={MapPin}
          value={formatFitnessDistance(distanceMeters)}
        />
        <StatCell
          label="Elev gain"
          icon={TrendingUp}
          value={formatElevation(elevationGainMeters)}
        />
        <StatCell
          label="Elev loss"
          icon={TrendingDown}
          value={formatElevation(elevationLossMeters)}
        />
        <StatCell
          label="Est. moving time"
          icon={Clock}
          value={formatPlannedRouteSeconds(movingSeconds)}
        />
      </StatStrip>
      {hasChart && (
        <PlannedRouteElevationChart profile={profile} className="p-4" />
      )}
    </Frame>
  )
}
