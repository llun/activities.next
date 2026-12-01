/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

import { PlannedRouteOverview } from './PlannedRouteOverview'

const mapProps: PlannedRouteMapProps[] = []
vi.mock('@/lib/components/fitness/PlannedRouteMapView', () => ({
  PlannedRouteMapView: (props: PlannedRouteMapProps) => {
    mapProps.push(props)
    return <div data-testid="route-map" aria-label={props.ariaLabel} />
  }
}))

const leg = (from: number, to: number, elevation: boolean) =>
  encodeLeg('snapped', [
    { lat: from, lng: 5, elevation: elevation ? 0 : null },
    { lat: (from + to) / 2, lng: 5, elevation: elevation ? 50 : null },
    { lat: to, lng: 5, elevation: elevation ? 0 : null }
  ])

const doc = (elevation: boolean): PlannedRouteDocument => ({
  version: 1,
  waypoints: [
    { lat: 52, lng: 5 },
    { lat: 52.01, lng: 5 },
    { lat: 52.02, lng: 5 }
  ],
  legs: [leg(52, 52.01, elevation), leg(52.01, 52.02, elevation)]
})

describe('PlannedRouteOverview', () => {
  beforeEach(() => {
    mapProps.length = 0
  })

  it('draws every leg as a solid line with start and end markers', () => {
    render(
      <PlannedRouteOverview
        name="Loop"
        doc={doc(true)}
        mapProvider={{ type: 'osm' }}
        distanceMeters={2224}
        elevationGainMeters={40}
        elevationLossMeters={38}
        movingSeconds={3600}
      />
    )

    expect(screen.getByLabelText('Map of Loop')).toBeInTheDocument()
    const props = mapProps[mapProps.length - 1]
    expect(props.editable).toBeFalsy()
    expect(props.lines.map((line) => line.style)).toEqual(['solid', 'solid'])
    expect(props.lines[0].points[0]).toEqual({ lat: 52, lng: 5 })
    expect(props.markers).toEqual([
      { lat: 52, lng: 5, role: 'start' },
      { lat: 52.02, lng: 5, role: 'end' }
    ])
    expect(screen.getByText('2.22 km')).toBeInTheDocument()
    expect(screen.getByText('40 m')).toBeInTheDocument()
    expect(screen.getByText('38 m')).toBeInTheDocument()
    expect(screen.getByText('1h')).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: /Elevation profile/ })
    ).toBeInTheDocument()
  })

  it('shows a dash for unknown totals and no chart without elevation', () => {
    render(
      <PlannedRouteOverview
        name="Flat"
        doc={doc(false)}
        mapProvider={{ type: 'osm' }}
        distanceMeters={2224}
        elevationGainMeters={null}
        elevationLossMeters={null}
        movingSeconds={null}
      />
    )

    expect(screen.getAllByText('Unavailable')).toHaveLength(3)
    expect(
      screen.queryByRole('img', { name: /Elevation profile/ })
    ).not.toBeInTheDocument()
  })
})
