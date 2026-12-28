import { roundAxisTicks } from './axisTicks'

describe('roundAxisTicks', () => {
  it.each([
    { min: 0, max: 20, ticks: [0, 5, 10, 15, 20] },
    { min: 0, max: 47, ticks: [0, 20, 40, 60] },
    { min: 0, max: 80, ticks: [0, 20, 40, 60, 80] },
    { min: 0, max: 131, ticks: [0, 50, 100, 150] },
    { min: 0, max: 5, ticks: [0, 2, 4, 6] },
    { min: 0, max: 0, ticks: [0, 1] },
    { min: -30, max: 20, ticks: [-40, -20, 0, 20] },
    { min: -95, max: 23, ticks: [-100, -50, 0, 50] }
  ])('marks $min to $max in round steps', ({ min, max, ticks }) => {
    expect(roundAxisTicks(min, max)).toEqual(ticks)
  })

  it('steps by 1, 2 or 5 times a power of ten and covers the range', () => {
    for (let max = 1; max < 700; max += 3.7) {
      const min = -max / 3
      const ticks = roundAxisTicks(min, max)
      expect(String(ticks[1] - ticks[0])).toMatch(/^[125]0*$/)
      expect(ticks).toContain(0)
      expect(ticks[0]).toBeLessThanOrEqual(min)
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(max)
      expect(ticks.length).toBeLessThanOrEqual(7)
    }
  })
})
