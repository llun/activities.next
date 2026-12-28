/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import {
  FORM_BAND_FILL,
  FORM_BAND_SWATCH,
  FitnessFatigueChart,
  SPORT_FILL,
  SPORT_SWATCH,
  TREND_MARKS,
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
      .filter((name) => name !== TREND_MARKS.load.mark)
    // Forms 12, -2, -20 and -40: one day in each band, in date order.
    expect(fills).toEqual([
      FORM_BAND_FILL.fresh,
      FORM_BAND_FILL.neutral,
      FORM_BAND_FILL.productive,
      FORM_BAND_FILL.overreaching
    ])
    for (const [band, swatch] of [
      ['Fresh', FORM_BAND_SWATCH.fresh],
      ['Neutral', FORM_BAND_SWATCH.neutral],
      ['Productive', FORM_BAND_SWATCH.productive],
      ['Overreaching', FORM_BAND_SWATCH.overreaching]
    ]) {
      const item = screen.getByText(band).closest('li')
      expect(item?.querySelector('span')).toHaveClass(swatch)
    }
  })

  it('marks both axes in round steps', () => {
    const { container } = render(<FitnessFatigueChart days={DAYS} />)
    const labels = Array.from(container.querySelectorAll('svg text')).map(
      (text) => text.textContent
    )
    // Fatigue tops out at 80; form runs from -40 to 12, at least -30 to 20.
    expect(labels).toEqual([
      ...['0', '20', '40', '60', '80'],
      'Form',
      ...['-40', '-20', '0', '20'],
      'Dec'
    ])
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
      SPORT_FILL.ride,
      SPORT_FILL.run
    ])
    expect(screen.getByText('Ride')).toBeInTheDocument()
    expect(screen.getByText('Run')).toBeInTheDocument()
    expect(screen.queryByText('Walk')).not.toBeInTheDocument()
    expect(
      within(container).getByText('Hours per week · last 2 weeks')
    ).toBeInTheDocument()
  })

  it('marks the hours in round steps', () => {
    const { container } = render(
      <WeeklyVolumeChart
        weeks={[{ weekStart: '2026-11-30', seconds: { ride: 7.4 * 3600 } }]}
      />
    )
    expect(
      Array.from(container.querySelectorAll('svg text')).map(
        (text) => text.textContent
      )
    ).toEqual(['0h', '2h', '4h', '6h', '8h'])
  })

  it('gives walk and other their own colours, in the stacking order', () => {
    const { container } = render(
      <WeeklyVolumeChart
        weeks={[
          {
            weekStart: '2026-11-30',
            seconds: { ride: 3600, run: 1800, walk: 1200, other: 600 }
          }
        ]}
      />
    )
    const weeks = container.querySelectorAll('svg g')
    const bars = Array.from(weeks[weeks.length - 1].querySelectorAll('rect'))
    expect(bars.map((bar) => bar.getAttribute('class'))).toEqual([
      SPORT_FILL.ride,
      SPORT_FILL.run,
      SPORT_FILL.walk,
      SPORT_FILL.other
    ])
    for (const [sport, swatch] of [
      ['Ride', SPORT_SWATCH.ride],
      ['Run', SPORT_SWATCH.run],
      ['Walk', SPORT_SWATCH.walk],
      ['Other', SPORT_SWATCH.other]
    ]) {
      const item = screen.getByText(sport).closest('li')
      expect(item?.querySelector('span')).toHaveClass(swatch)
    }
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
