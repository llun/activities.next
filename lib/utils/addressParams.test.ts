import { pickAddressParams } from './addressParams'

describe('pickAddressParams', () => {
  it('reads the named parameters, and none for one that is missing, empty or repeated', () => {
    expect(
      pickAddressParams(
        { region: 'world', sport: '', year: ['2024', '2025'], other: 'x' },
        ['region', 'sport', 'year', 'range']
      )
    ).toEqual({ region: 'world', sport: null, year: null, range: null })
  })
})
