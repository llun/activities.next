/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import type { FitnessPaceUnit } from '@/lib/utils/fitness'

import { ActivitySplitsTables } from './ActivitySplitsTables'
import type { ActivitySplit } from './fitnessActivityMetrics'

const split = (
  key: string,
  overrides: Partial<ActivitySplit> = {}
): ActivitySplit => ({
  key,
  label: key,
  subline: null,
  startSeconds: 0,
  endSeconds: 302,
  durationSeconds: 302,
  distanceMeters: 5000,
  avgSpeedKmh: 31.2,
  avgPower: 245,
  avgHeartRate: 152,
  avgCadence: 88,
  gainMeters: 40,
  gradePercent: 0.8,
  ...overrides
})

const renderTables = (paceUnit: FitnessPaceUnit | null = null) =>
  render(
    <ActivitySplitsTables
      laps={[split('Lap 1')]}
      climbs={[split('Climb 1', { gainMeters: 120, gradePercent: 3.1 })]}
      lapsMeta="1 · every 5 km"
      paceUnit={paceUnit}
      selectedKey={null}
      onSelect={vi.fn()}
    />
  )

const headersOf = (table: HTMLElement, hidden: boolean) =>
  within(table)
    .getAllByRole('columnheader')
    .filter((th) => th.classList.contains('hidden') === hidden)
    .map((th) => th.textContent)

describe('ActivitySplitsTables pace', () => {
  it.each([
    { paceUnit: '/km' as const, pace: '1:55 /km' },
    { paceUnit: '/100 m' as const, pace: '0:12 /100 m' }
  ])('shows each lap as a pace $paceUnit', ({ paceUnit, pace }) => {
    renderTables(paceUnit)
    const laps = screen.getAllByRole('table')[0]
    expect(headersOf(laps, true)).toContain('Pace')
    expect(within(laps).getByText(pace)).toBeInTheDocument()
  })
})

describe('ActivitySplitsTables on a phone', () => {
  it('keeps the name, distance and time on Laps and folds the rest under the name', () => {
    renderTables()
    const laps = screen.getAllByRole('table')[0]
    expect(laps).toHaveClass('sm:min-w-[720px]')
    expect(laps).not.toHaveClass('min-w-[720px]')
    expect(headersOf(laps, false)).toEqual(['Lap', 'Time', 'Distance'])
    expect(headersOf(laps, true)).toEqual([
      'Speed',
      'Power',
      'HR',
      'Cadence',
      'Gain',
      'Grade'
    ])
    const folded = within(laps).getByText(
      '31.2 km/h · 245 W · HR 152 · Cadence 88 · 40 m · 0.8 %'
    )
    expect(folded).toHaveClass('sm:hidden', 'font-mono')
  })

  it('keeps gain instead of time on Climbs', () => {
    renderTables()
    const climbs = screen.getAllByRole('table')[1]
    expect(headersOf(climbs, false)).toEqual(['Climb', 'Distance', 'Gain'])
    expect(
      within(climbs).getByText(
        '5:02 · 31.2 km/h · 245 W · HR 152 · Cadence 88 · 3.1 %'
      )
    ).toBeInTheDocument()
  })
})
