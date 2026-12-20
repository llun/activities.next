import { parseHeatmapVariantQuery } from './variantQuery'

const parse = (query: string) =>
  parseHeatmapVariantQuery(new URLSearchParams(query))

describe('parseHeatmapVariantQuery', () => {
  it('reads no variant parameters as the full map', () => {
    expect(parse('z=4&tiles=1/2')).toEqual({ variantKey: '' })
  })

  it('reads the full map spelled out', () => {
    expect(parse('period_type=all_time&period_key=all')).toEqual({
      variantKey: ''
    })
  })

  it('reads a sport over all time', () => {
    expect(
      parse('activity_type=Running&period_type=all_time&period_key=all')
    ).toEqual({ variantKey: 'all_time:all:Running' })
  })

  it('trims the sport and reads a blank one as every sport', () => {
    expect(
      parse('activity_type=%20Running%20&period_type=yearly&period_key=2024')
    ).toEqual({ variantKey: 'yearly:2024:Running' })
    expect(
      parse('activity_type=%20&period_type=yearly&period_key=2024')
    ).toEqual({ variantKey: 'yearly:2024:' })
  })

  it('takes the first of a repeated parameter', () => {
    expect(
      parse(
        'activity_type=Running&activity_type=Cycling&period_type=all_time&period_key=all'
      )
    ).toEqual({ variantKey: 'all_time:all:Running' })
  })

  it.each([
    ['a month', 'period_type=monthly&period_key=2024-05'],
    ['a key outside its grammar', 'period_type=yearly&period_key=24'],
    ['an all-time key other than all', 'period_type=all_time&period_key=2024'],
    ['a sport without a period', 'activity_type=Running'],
    ['a period type without a key', 'period_type=yearly'],
    ['an unknown period type', 'period_type=weekly&period_key=2024'],
    [
      'a NUL byte in the sport',
      'activity_type=Run%00&period_type=all_time&period_key=all'
    ],
    [
      'a scope too long to be a pyramid',
      `activity_type=${'x'.repeat(300)}&period_type=all_time&period_key=all`
    ]
  ])('refuses %s', (_label, query) => {
    expect(parse(query)).toBeNull()
  })
})
