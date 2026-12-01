/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render } from '@testing-library/react'

import { PLANNED_ROUTE_PREVIEW_PRECISION } from '@/lib/fitness/plannedRoute/types'
import { encodePolyline } from '@/lib/utils/polyline'

import { RouteOutline } from './RouteOutline'

const encode = (points: { lat: number; lng: number }[]) =>
  encodePolyline(points, PLANNED_ROUTE_PREVIEW_PRECISION)

const pathPoints = (d: string) =>
  [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((match) => [
    Number(match[1]),
    Number(match[2])
  ])

describe('RouteOutline', () => {
  it('draws the decoded route as one hidden path in the 72 x 52 box', () => {
    const { container } = render(
      <RouteOutline
        polyline={encode([
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
          { lat: 0, lng: 2 }
        ])}
        className="size-12"
      />
    )

    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('focusable', 'false')
    expect(svg).toHaveAttribute('viewBox', '0 0 72 52')
    expect(svg).toHaveAttribute('class', 'size-12')
    const paths = container.querySelectorAll('path')
    expect(paths).toHaveLength(1)
    expect(paths[0]).toHaveAttribute('fill', 'none')
    expect(paths[0]).toHaveAttribute('class', 'stroke-primary')
    expect(paths[0]).toHaveAttribute('vector-effect', 'non-scaling-stroke')
    // 2° wide by 1° tall: the width fills the 60 units inside the padding, the
    // height is scaled by the same factor and centred, north up.
    expect(pathPoints(paths[0].getAttribute('d') ?? '')).toEqual([
      [6, 41],
      [36, 11],
      [66, 41]
    ])
  })

  it('narrows longitude by the cosine of the middle latitude', () => {
    const { container } = render(
      <RouteOutline
        polyline={encode([
          { lat: 60, lng: 0 },
          { lat: 60, lng: 1 },
          { lat: 60.5, lng: 1 }
        ])}
      />
    )

    const [start, end, north] = pathPoints(
      container.querySelector('path')?.getAttribute('d') ?? ''
    )
    const width = end[0] - start[0]
    const height = end[1] - north[1]
    expect(width / height).toBeCloseTo(
      Math.cos((60.25 * Math.PI) / 180) / 0.5,
      1
    )
  })

  it.each([
    { description: 'an empty polyline', polyline: '' },
    { description: 'a single point', polyline: encode([{ lat: 1, lng: 2 }]) }
  ])('draws no path for $description', ({ polyline }) => {
    const { container } = render(<RouteOutline polyline={polyline} />)

    expect(container.querySelector('svg')).not.toBeNull()
    expect(container.querySelector('path')).toBeNull()
  })

  it('draws a route that never moves as a dot in the middle', () => {
    const { container } = render(
      <RouteOutline
        polyline={encode([
          { lat: 1, lng: 2 },
          { lat: 1, lng: 2 }
        ])}
      />
    )

    expect(
      pathPoints(container.querySelector('path')?.getAttribute('d') ?? '')
    ).toEqual([
      [36, 26],
      [36, 26]
    ])
  })
})
