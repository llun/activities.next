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
