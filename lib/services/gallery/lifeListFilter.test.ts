import {
  parseLifeListFilter,
  toLifeListCsvFileName,
  toLifeListSearch
} from '@/lib/services/gallery/lifeListFilter'

describe('parseLifeListFilter', () => {
  it('reads a year and an upper-cased country', () => {
    expect(parseLifeListFilter({ year: '2026', country: 'gb' })).toEqual({
      year: 2026,
      country: 'GB'
    })
  })

  it('reads anything malformed as all', () => {
    expect(parseLifeListFilter({ year: '26', country: 'GBR' })).toEqual({
      year: null,
      country: null
    })
    expect(parseLifeListFilter({ year: '2026x', country: '1A' })).toEqual({
      year: null,
      country: null
    })
    expect(parseLifeListFilter({})).toEqual({ year: null, country: null })
  })

  it('takes the first of a repeated parameter', () => {
    expect(
      parseLifeListFilter({ year: ['2025', '2026'], country: ['NO'] })
    ).toEqual({ year: 2025, country: 'NO' })
  })
})

describe('toLifeListSearch', () => {
  it('names only what was picked', () => {
    expect(toLifeListSearch({ year: null, country: null })).toBe('')
    expect(toLifeListSearch({ year: 2026, country: null })).toBe('?year=2026')
    expect(toLifeListSearch({ year: null, country: 'GB' })).toBe('?country=GB')
    expect(toLifeListSearch({ year: 2026, country: 'GB' })).toBe(
      '?year=2026&country=GB'
    )
  })

  it('writes a year before 1000 in four digits so it reads back', () => {
    expect(toLifeListSearch({ year: 800, country: null })).toBe('?year=0800')
    expect(parseLifeListFilter({ year: '0800' })).toEqual({
      year: 800,
      country: null
    })
  })

  it('round-trips through the parser', () => {
    const filter = { year: 2024, country: 'IS' }
    const params = new URLSearchParams(toLifeListSearch(filter))
    expect(
      parseLifeListFilter({
        year: params.get('year'),
        country: params.get('country')
      })
    ).toEqual(filter)
  })
})

describe('toLifeListCsvFileName', () => {
  it('names the file after the pick', () => {
    expect(toLifeListCsvFileName({ year: null, country: null })).toBe(
      'life-list.csv'
    )
    expect(toLifeListCsvFileName({ year: 2026, country: 'GB' })).toBe(
      'life-list-2026-GB.csv'
    )
    expect(toLifeListCsvFileName({ year: null, country: 'NO' })).toBe(
      'life-list-NO.csv'
    )
  })
})
