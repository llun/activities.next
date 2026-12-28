import {
  isFilteredSelection,
  resolveHeatmapSelection,
  selectionScope,
  sportMenuOptions,
  yearMenuOptions
} from './heatmapFilterMenus'

const options = {
  sports: [
    { activityType: 'cycling', years: [2024, 2026] },
    { activityType: 'running', years: [2025] }
  ],
  years: [2026, 2025, 2024]
}

describe('heatmapFilterMenus', () => {
  it('maps a selection to the scope the API takes', () => {
    expect(selectionScope({ year: null })).toEqual({
      activityType: undefined,
      periodType: 'all_time',
      periodKey: 'all'
    })
    expect(selectionScope({ activityType: 'cycling', year: 2026 })).toEqual({
      activityType: 'cycling',
      periodType: 'yearly',
      periodKey: '2026'
    })
  })

  it('counts a selection as filtered when either menu has a pick', () => {
    expect(isFilteredSelection({ year: null })).toBe(false)
    expect(isFilteredSelection({ activityType: 'cycling', year: null })).toBe(
      true
    )
    expect(isFilteredSelection({ year: 2026 })).toBe(true)
  })

  it('lists the sports of the picked year only', () => {
    expect(sportMenuOptions(options, 2025).map((o) => o.value)).toEqual([
      '',
      'running'
    ])
    expect(sportMenuOptions(options, null).map((o) => o.label)).toEqual([
      'All sports',
      'Cycling',
      'Running'
    ])
  })

  it('lists the picked sport years newest first, and none for an unknown sport', () => {
    expect(yearMenuOptions(options, 'cycling').map((o) => o.value)).toEqual([
      '',
      '2026',
      '2024'
    ])
    expect(yearMenuOptions(options, 'swimming').map((o) => o.label)).toEqual([
      'All time'
    ])
  })

  it.each([
    { sport: 'cycling', year: '2024', expected: ['cycling', 2024] },
    { sport: null, year: '2025', expected: [undefined, 2025] },
    // Cycling has no routes that year.
    { sport: 'cycling', year: '2025', expected: ['cycling', null] },
    { sport: 'swimming', year: '1999', expected: [undefined, null] },
    { sport: null, year: null, expected: [undefined, null] }
  ])('reads $sport and $year from an address', ({ sport, year, expected }) => {
    const selection = resolveHeatmapSelection(options, { sport, year })
    expect([selection.activityType, selection.year]).toEqual(expected)
  })
})
