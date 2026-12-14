/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render } from '@testing-library/react'

import {
  ActivityDistributionRow,
  getPowerCurveTicks
} from '@/app/(timeline)/[actor]/[status]/ActivityDistributionRow'
import { computeZoneTimes } from '@/app/(timeline)/[actor]/[status]/fitnessChartData'
import {
  DEFAULT_HEART_RATE_ZONES,
  getPowerZones
} from '@/lib/fitness/trainingZones'

const heartRateZones = computeZoneTimes(
  [110, 130, 150, 165, 180],
  300,
  DEFAULT_HEART_RATE_ZONES
)
const powerZones = computeZoneTimes(
  [100, 180, 220, 260, 300],
  300,
  getPowerZones({ functionalThresholdPower: 260 }) ?? []
)
const powerDistribution = {
  bins: [
    { fromWatts: 100, minutes: 2 },
    { fromWatts: 125, minutes: 3 }
  ],
  isLastOpenEnded: false
}
const powerCurve = [
  { durationSeconds: 5, watts: 400 },
  { durationSeconds: 60, watts: 300 }
]

const renderRow = (withPowerZones: boolean) =>
  render(
    <ActivityDistributionRow
      heartRateZones={heartRateZones}
      powerZones={withPowerZones ? powerZones : []}
      heartRateStats={{ avg: 140, max: 180 }}
      powerDistribution={powerDistribution}
      avgPower={210}
      maxPower={400}
      powerCurve={powerCurve}
    />
  )

describe('ActivityDistributionRow layout', () => {
  it('lays three sections three across on a wide column', () => {
    const { container } = renderRow(false)
    const grid = container.querySelector('#zones')

    expect(grid?.children).toHaveLength(3)
    expect(grid?.className).toContain('@min-[820px]:grid-cols-3')
  })

  it('pairs four sections two by two instead of leaving one alone', () => {
    const { container } = renderRow(true)
    const grid = container.querySelector('#zones')

    expect(grid?.children).toHaveLength(4)
    expect(grid?.className).not.toContain('@min-[820px]:grid-cols-3')
    expect(grid?.className).toContain('@min-[600px]:grid-cols-2')
  })
})

describe('getPowerCurveTicks', () => {
  const labels = (lastSeconds: number) =>
    getPowerCurveTicks(lastSeconds).map(([, label]) => label)

  it('keeps 5 min off a 45 min end label', () => {
    // 5 min sits at 72% of a 45 min log axis, where its label ran into the
    // right-aligned "45 min" on a narrow chart.
    expect(labels(45 * 60)).toEqual(['1 min'])
  })

  it('keeps 5 min off a 14 min end label', () => {
    expect(labels(14 * 60)).toEqual(['1 min'])
  })

  it('shows the ticks that fit on a long ride', () => {
    expect(labels(4 * 3600)).toEqual(['1 min', '5 min'])
  })

  it('keeps every tick in the first 70% and 15% apart', () => {
    for (const last of [120, 600, 1800, 2700, 3600, 7200, 14400]) {
      const ticks = getPowerCurveTicks(last)
      for (const [, , share] of ticks) expect(share).toBeLessThanOrEqual(0.7)
      for (let index = 1; index < ticks.length; index += 1) {
        expect(ticks[index][2] - ticks[index - 1][2]).toBeGreaterThanOrEqual(
          0.15
        )
      }
    }
  })
})
