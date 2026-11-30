import {
  declaredAgeFromBirthDate,
  isValidBirthDate,
  parseBirthDate
} from './birthDate'

const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`)

describe('parseBirthDate', () => {
  it('accepts a real calendar date', () => {
    expect(parseBirthDate('1990-02-28')).toEqual({
      year: 1990,
      month: 2,
      day: 28
    })
    expect(parseBirthDate('2000-02-29')).not.toBeNull()
  })

  it.each([
    '2001-02-29',
    '2001-02-30',
    '2001-13-01',
    '2001-00-10',
    '1990-1-1',
    'x'
  ])('rejects %s', (value) => {
    expect(parseBirthDate(value)).toBeNull()
  })
})

describe('isValidBirthDate', () => {
  const now = at('2026-11-30')

  it('accepts today and 1900-01-01', () => {
    expect(isValidBirthDate('2026-11-30', now)).toBe(true)
    expect(isValidBirthDate('1900-01-01', now)).toBe(true)
  })

  it('rejects a future date and anything before 1900', () => {
    expect(isValidBirthDate('2026-12-01', now)).toBe(false)
    expect(isValidBirthDate('1899-12-31', now)).toBe(false)
  })
})

describe('declaredAgeFromBirthDate', () => {
  it('counts the birthday today as reached', () => {
    expect(declaredAgeFromBirthDate('2008-11-30', at('2026-11-30'))).toEqual({
      isOverAge13: true,
      isOverAge16: true,
      isOverAge18: true
    })
  })

  it('counts the day before the birthday as not yet reached', () => {
    // 18 tomorrow: still 17 today.
    expect(declaredAgeFromBirthDate('2008-12-01', at('2026-11-30'))).toEqual({
      isOverAge13: true,
      isOverAge16: true,
      isOverAge18: false
    })
  })

  it.each([
    [
      '2013-11-30',
      { isOverAge13: true, isOverAge16: false, isOverAge18: false }
    ],
    [
      '2013-12-01',
      { isOverAge13: false, isOverAge16: false, isOverAge18: false }
    ],
    [
      '2010-11-30',
      { isOverAge13: true, isOverAge16: true, isOverAge18: false }
    ],
    [
      '2010-12-01',
      { isOverAge13: true, isOverAge16: false, isOverAge18: false }
    ],
    ['2008-11-30', { isOverAge13: true, isOverAge16: true, isOverAge18: true }],
    ['2008-12-01', { isOverAge13: true, isOverAge16: true, isOverAge18: false }]
  ])('computes exactly 13/16/18 for %s', (birthDate, expected) => {
    expect(declaredAgeFromBirthDate(birthDate, at('2026-11-30'))).toEqual(
      expected
    )
  })

  it('counts a Feb 29 birthday from Mar 1 in a non-leap year', () => {
    // 18 on 2026-02-29, which does not exist; the reference counts it from
    // Mar 1, so the day before is still 17.
    expect(declaredAgeFromBirthDate('2008-02-29', at('2026-02-28'))).toEqual({
      isOverAge13: true,
      isOverAge16: true,
      isOverAge18: false
    })
    expect(declaredAgeFromBirthDate('2008-02-29', at('2026-03-01'))).toEqual({
      isOverAge13: true,
      isOverAge16: true,
      isOverAge18: true
    })
  })

  it('returns null for a value that is not a real date', () => {
    expect(declaredAgeFromBirthDate('2001-02-30', at('2026-11-30'))).toBeNull()
  })
})
