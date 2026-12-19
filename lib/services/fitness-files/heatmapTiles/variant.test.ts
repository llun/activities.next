import {
  FULL_MAP_PYRAMID_VARIANT,
  pyramidVariantKey
} from '@/lib/services/fitness-files/heatmapTiles/variant'

describe('pyramidVariantKey', () => {
  it('maps every sport over all time to the full map', () => {
    expect(
      pyramidVariantKey({
        activityType: null,
        periodType: 'all_time',
        periodKey: 'all'
      })
    ).toBe(FULL_MAP_PYRAMID_VARIANT)
  })

  it('never tiles an empty activity type, which the file query reads as a filter', () => {
    expect(
      pyramidVariantKey({
        activityType: '',
        periodType: 'all_time',
        periodKey: 'all'
      })
    ).toBeNull()
    expect(
      pyramidVariantKey({
        activityType: '',
        periodType: 'yearly',
        periodKey: '2024'
      })
    ).toBeNull()
  })

  it('keys a sport, a year, and a sport in a year', () => {
    expect(
      pyramidVariantKey({
        activityType: 'running',
        periodType: 'all_time',
        periodKey: 'all'
      })
    ).toBe('all_time:all:running')
    expect(
      pyramidVariantKey({
        activityType: null,
        periodType: 'yearly',
        periodKey: '2024'
      })
    ).toBe('yearly:2024:')
    expect(
      pyramidVariantKey({
        activityType: 'cycling',
        periodType: 'yearly',
        periodKey: '2024'
      })
    ).toBe('yearly:2024:cycling')
  })

  it('keeps a sport that holds a colon last, so the key stays unambiguous', () => {
    expect(
      pyramidVariantKey({
        activityType: 'trail:running',
        periodType: 'yearly',
        periodKey: '2023'
      })
    ).toBe('yearly:2023:trail:running')
  })

  it('never tiles a month, an invalid period key or an over-long key', () => {
    expect(
      pyramidVariantKey({
        activityType: null,
        periodType: 'monthly',
        periodKey: '2024-05'
      })
    ).toBeNull()
    expect(
      pyramidVariantKey({
        activityType: null,
        periodType: 'all_time',
        periodKey: '2024'
      })
    ).toBeNull()
    expect(
      pyramidVariantKey({
        activityType: null,
        periodType: 'yearly',
        periodKey: 'all'
      })
    ).toBeNull()
    expect(
      pyramidVariantKey({
        activityType: 'x'.repeat(243),
        periodType: 'yearly',
        periodKey: '2024'
      })
    ).toHaveLength(255)
    expect(
      pyramidVariantKey({
        activityType: 'x'.repeat(244),
        periodType: 'yearly',
        periodKey: '2024'
      })
    ).toBeNull()
  })
})
