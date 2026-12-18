/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import {
  FitnessFatigueChart,
  WeeklyVolumeChart,
  formatSigned
} from './TrainingCharts'

// jsdom lays nothing out, so every element is 0 px wide and the charts would
// draw no svg; give them a width.
let widthSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  widthSpy = vi
    .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    .mockReturnValue(600)
})
afterEach(() => widthSpy.mockRestore())

const DAYS = [
  { date: '2026-11-30', load: 120, fitness: 40, fatigue: 30, form: 12 },
  { date: '2026-12-01', load: 0, fitness: 40, fatigue: 28, form: -2 },
  { date: '2026-12-02', load: 300, fitness: 45, fatigue: 60, form: -20 },
  { date: '2026-12-03', load: 200, fitness: 47, fatigue: 80, form: -40 }
]

describe('FitnessFatigueChart', () => {
  it('draws the chart with a summary of the last day', () => {
    render(<FitnessFatigueChart days={DAYS} />)
    expect(
      screen.getByRole('img', {
        name: /^Fitness 47, fatigue 80 and form -40 on .*, over 4 days\.$/
      })
    ).toBeInTheDocument()
  })

  it('colours each day’s form bar by its band, and names all four bands', () => {
    const { container } = render(<FitnessFatigueChart days={DAYS} />)
    const fills = Array.from(container.querySelectorAll('rect'))
      .map((rect) => rect.getAttribute('class'))
      .filter((name) => name?.startsWith('fill-') && !name.includes('/'))
    expect(fills).toEqual(
      expect.arrayContaining([
        'fill-info',
        'fill-muted-foreground',
        'fill-success',
        'fill-destructive'
      ])
    )
    for (const band of ['Fresh', 'Neutral', 'Productive', 'Overreaching']) {
      expect(screen.getByText(band)).toBeInTheDocument()
    }
  })
})

describe('WeeklyVolumeChart', () => {
  const WEEKS = [
    { weekStart: '2026-11-23', seconds: { ride: 7200 } },
    { weekStart: '2026-11-30', seconds: { ride: 3600, run: 1800 } }
  ]

  it('stacks each week’s hours by sport and lists only the sports it has', () => {
    const { container } = render(<WeeklyVolumeChart weeks={WEEKS} />)
    expect(
      screen.getByRole('img', {
        name: 'Hours per week over 2 weeks; the busiest week had 2.0 hours.'
      })
    ).toBeInTheDocument()
    const lastWeek = container.querySelectorAll('svg g')
    const bars = Array.from(
      lastWeek[lastWeek.length - 1].querySelectorAll('rect')
    )
    expect(bars.map((bar) => bar.getAttribute('class'))).toEqual([
      'fill-primary',
      'fill-success'
    ])
    expect(screen.getByText('Ride')).toBeInTheDocument()
    expect(screen.getByText('Run')).toBeInTheDocument()
    expect(screen.queryByText('Walk')).not.toBeInTheDocument()
    expect(
      within(container).getByText('Hours per week · last 2 weeks')
    ).toBeInTheDocument()
  })
})

describe('formatSigned', () => {
  it.each([
    [6.4, '+6'],
    [0.2, '0'],
    [-23.4, '-23']
  ])('writes %d as %s', (value, text) => {
    expect(formatSigned(value)).toBe(text)
  })
})
