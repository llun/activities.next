/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { buildGappedChartPaths } from '@/app/(timeline)/[actor]/[status]/fitnessChartData'
import { ANALYSIS_SERIES_COLOURS } from '@/lib/components/fitness/palette'

import { PlannedRouteElevationChart } from './PlannedRouteElevationChart'

const profileOf = (stepMeters: number, elevations: number[]) =>
  elevations.map((elevationMeters, index) => ({
    distanceMeters: index * stepMeters,
    elevationMeters
  }))

describe('PlannedRouteElevationChart', () => {
  it.each([
    { description: 'no points', profile: [] },
    { description: 'one point', profile: profileOf(30, [12]) }
  ])('renders nothing for $description', ({ profile }) => {
    const { container } = render(
      <PlannedRouteElevationChart profile={profile} />
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('labels the range and distance and draws the padded series', () => {
    const elevations = [10.4, 20, 35.6, 18]
    const { container } = render(
      <PlannedRouteElevationChart
        profile={profileOf(2000, elevations)}
        className="mt-4"
      />
    )

    const chart = screen.getByRole('img', {
      name: 'Elevation profile, from 10 m to 36 m over 6.0 km'
    })
    expect(chart).toHaveClass('mt-4')
    expect(screen.getByText('Elevation')).toHaveClass(
      'font-mono',
      'uppercase',
      'text-muted-foreground'
    )
    expect(screen.getByText('10 m to 36 m')).toHaveClass('tabular-nums')

    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('viewBox', '0 0 1000 100')
    expect(svg).toHaveAttribute('preserveAspectRatio', 'none')
    const expected = buildGappedChartPaths(elevations, 8.4, 37.6, 1000, 100)
    const [area, line] = container.querySelectorAll('path')
    expect(area).toHaveAttribute('d', expected.area)
    expect(area).toHaveClass(ANALYSIS_SERIES_COLOURS.elevation.fill)
    expect(line).toHaveAttribute('d', expected.line)
    expect(line).toHaveClass(ANALYSIS_SERIES_COLOURS.elevation.stroke)
    expect(line).toHaveAttribute('vector-effect', 'non-scaling-stroke')

    expect(
      screen
        .getAllByTestId('chart-time-label')
        .map((label) => label.textContent)
    ).toEqual(['0 km', '1.5 km', '3.0 km', '4.5 km', '6.0 km'])
  })

  it('draws a 100,001-point profile where spreading it would throw', () => {
    // Safari refuses more than 65,536 arguments to one call.
    const { min, max } = Math
    const refuseLongCalls =
      (fn: (...values: number[]) => number) =>
      (...values: number[]) => {
        if (values.length > 65_536) throw new RangeError('Too many arguments')
        return fn(...values)
      }
    vi.spyOn(Math, 'min').mockImplementation(refuseLongCalls(min))
    vi.spyOn(Math, 'max').mockImplementation(refuseLongCalls(max))
    const elevations = Array.from(
      { length: 100_001 },
      (_, index) => 100 + (index % 50)
    )

    try {
      render(<PlannedRouteElevationChart profile={profileOf(1, elevations)} />)
    } finally {
      vi.restoreAllMocks()
    }

    expect(
      screen.getByRole('img', {
        name: 'Elevation profile, from 100 m to 149 m over 100 km'
      })
    ).toBeVisible()
  })

  it('drops the decimal from distances of 10 km and more', () => {
    render(<PlannedRouteElevationChart profile={profileOf(12000, [5, 6, 7])} />)

    expect(
      screen.getByRole('img', {
        name: 'Elevation profile, from 5 m to 7 m over 24 km'
      })
    ).toBeVisible()
    expect(
      screen
        .getAllByTestId('chart-time-label')
        .map((label) => label.textContent)
    ).toEqual(['0 km', '6.0 km', '12 km', '18 km', '24 km'])
  })
})
