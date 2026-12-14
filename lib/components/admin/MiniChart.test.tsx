/**
 * @vitest-environment jsdom
 */
import { render } from '@testing-library/react'

import { MiniChart } from './MiniChart'

describe('MiniChart', () => {
  it('fills the area with a gradient that fades from the line colour to transparent', () => {
    const { container } = render(
      <MiniChart data={[1, 3, 2, 5]} color="#123456" height={40} />
    )

    const gradient = container.querySelector('linearGradient')
    expect(gradient).not.toBeNull()
    // Top (0) to baseline (the chart height) in the svg's own units; a
    // zero-length vector would paint the whole area in the last, transparent stop.
    expect(gradient!.getAttribute('gradientUnits')).toBe('userSpaceOnUse')
    expect(gradient!.getAttribute('y1')).toBe('0')
    expect(gradient!.getAttribute('y2')).toBe('40')
    const stops = gradient!.querySelectorAll('stop')
    expect(stops).toHaveLength(2)
    expect(stops[0].getAttribute('stop-color')).toBe('#123456')
    expect(stops[0].getAttribute('stop-opacity')).toBe('0.2')
    expect(stops[1].getAttribute('stop-color')).toBe('#123456')
    expect(stops[1].getAttribute('stop-opacity')).toBe('0')

    const [area] = container.querySelectorAll('path')
    expect(area.getAttribute('fill')).toBe(`url(#${gradient!.id})`)
  })

  it('keeps the stroke an even width however the svg is stretched', () => {
    const { container } = render(<MiniChart data={[1, 3, 2, 5]} />)

    const line = container.querySelectorAll('path')[1]
    expect(line.getAttribute('stroke-width')).toBe('1.5')
    expect(line.getAttribute('vector-effect')).toBe('non-scaling-stroke')
  })

  it('gives each chart its own gradient id', () => {
    const { container } = render(
      <>
        <MiniChart data={[1, 2, 3]} />
        <MiniChart data={[3, 2, 1]} />
      </>
    )

    const ids = [...container.querySelectorAll('linearGradient')].map(
      (gradient) => gradient.id
    )
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('draws nothing for fewer than two points', () => {
    const { container } = render(<MiniChart data={[4]} />)
    expect(container.querySelector('path')).toBeNull()
  })

  it('is an image named by its summary, or hidden without one', () => {
    const { container, rerender } = render(
      <MiniChart data={[1, 2]} label="Posts: 3 in the last 7d" />
    )
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.getAttribute('aria-label')).toBe('Posts: 3 in the last 7d')

    rerender(<MiniChart data={[1, 2]} />)
    expect(container.querySelector('svg')!.getAttribute('aria-hidden')).toBe(
      'true'
    )
  })

  it('titles each point, each over its own slice of the chart', () => {
    const { container } = render(
      <MiniChart data={[1, 3, 2]} pointTitles={['a: 1', 'b: 3', 'c: 2']} />
    )

    const slices = [...container.querySelectorAll('rect')]
    expect(slices.map((rect) => rect.textContent)).toEqual([
      'a: 1',
      'b: 3',
      'c: 2'
    ])
    // 200 wide, 3 points: half a slice at each end, a whole one between.
    expect(slices.map((rect) => rect.getAttribute('x'))).toEqual([
      '0',
      '50',
      '150'
    ])
    expect(slices.map((rect) => rect.getAttribute('width'))).toEqual([
      '50',
      '100',
      '50'
    ])
  })
})
