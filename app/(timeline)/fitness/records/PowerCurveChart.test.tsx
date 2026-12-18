/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import { PowerCurveChart } from './PowerCurveChart'

describe('PowerCurveChart', () => {
  // jsdom lays nothing out: give the chart a width so it draws.
  let restore: () => void = () => {}
  beforeEach(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth'
    )
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 600
    })
    restore = () => {
      if (descriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', descriptor)
      }
    }
  })
  afterEach(() => restore())

  it('draws a curve of one duration as a point', () => {
    const { container } = render(
      <PowerCurveChart
        curve={[{ seconds: 5, watts: 900 }]}
        allTime={null}
        rangeLabel="2026"
      />
    )

    expect(
      container.querySelector('[data-testid="power-curve-single-point"]')
    ).not.toBeNull()
    expect(container.querySelector('path.stroke-primary')).toBeNull()
  })

  it('draws a line, and no lone point, for two or more durations', () => {
    const { container } = render(
      <PowerCurveChart
        curve={[
          { seconds: 5, watts: 900 },
          { seconds: 60, watts: 500 }
        ]}
        allTime={null}
        rangeLabel="2026"
      />
    )

    expect(container.querySelector('path.stroke-primary')).not.toBeNull()
    expect(
      container.querySelector('[data-testid="power-curve-single-point"]')
    ).toBeNull()
  })

  it('steps through the durations with the arrow keys and lists them for a screen reader', () => {
    render(
      <PowerCurveChart
        curve={[
          { seconds: 5, watts: 900 },
          { seconds: 60, watts: 500 },
          { seconds: 1200, watts: 260 }
        ]}
        allTime={[
          { seconds: 5, watts: 950 },
          { seconds: 60, watts: 520 },
          { seconds: 1200, watts: 270 }
        ]}
        rangeLabel="2026"
      />
    )

    const chart = screen.getByRole('img', { name: /Power curve for 2026/ })
    expect(chart).toHaveAttribute('tabindex', '0')
    const readout = document.querySelector('[aria-live]')
    expect(readout).toHaveAttribute('aria-live', 'off')
    // A click focuses the chart too: only a key makes the readout live.
    fireEvent.focus(chart)
    expect(readout).toHaveAttribute('aria-live', 'off')

    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(readout).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByText(/5 s · 900 W · all time 950 W/)).toBeInTheDocument()
    // The pointer takes over: the readout goes quiet again.
    fireEvent.pointerMove(chart, { clientX: 100 })
    expect(readout).toHaveAttribute('aria-live', 'off')
    fireEvent.keyDown(chart, { key: 'Home' })
    expect(readout).toHaveAttribute('aria-live', 'polite')
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(screen.getByText(/1 min · 500 W/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'End' })
    expect(screen.getByText(/20 min · 260 W/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(screen.getByText(/20 min · 260 W/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'Home' })
    expect(screen.getByText(/5 s · 900 W/)).toBeInTheDocument()

    // Down and Left step back, Up and Right forward, clamped at both ends.
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(screen.getByText(/5 s · 900 W/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'ArrowUp' })
    expect(screen.getByText(/1 min · 500 W/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'ArrowDown' })
    expect(screen.getByText(/5 s · 900 W/)).toBeInTheDocument()
    // A handled key does not scroll the page; Tab still moves focus.
    expect(fireEvent.keyDown(chart, { key: 'ArrowRight' })).toBe(false)
    expect(fireEvent.keyDown(chart, { key: 'Tab' })).toBe(true)

    const points = screen.getByRole('list', {
      name: 'Power curve points, 2026'
    })
    expect(points).toHaveClass('sr-only')
    expect(
      within(points)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['5 s: 900 W', '1 min: 500 W', '20 min: 260 W'])

    fireEvent.blur(chart)
    expect(readout).toHaveAttribute('aria-live', 'off')
    expect(readout).toBeEmptyDOMElement()
  })

  it('starts at the shortest duration when the first key is Left', () => {
    render(
      <PowerCurveChart
        curve={[
          { seconds: 5, watts: 900 },
          { seconds: 60, watts: 500 }
        ]}
        allTime={null}
        rangeLabel="2026"
      />
    )
    fireEvent.keyDown(screen.getByRole('img'), { key: 'ArrowLeft' })
    expect(screen.getByText(/5 s · 900 W/)).toBeInTheDocument()
  })
})
