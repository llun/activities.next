import { withTimeZone } from '@/lib/testing/withTimeZone'

import {
  formatClockTime,
  formatCompactRelativeTime,
  formatDate,
  formatDateTime,
  formatDateWithWeekday,
  formatMonthYear,
  toDateTimeAttribute
} from './formatDate'

const NOW = Date.UTC(2026, 9, 2, 12, 0, 0)
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const ago = (ms: number) => formatCompactRelativeTime(NOW - ms, NOW)

describe('formatCompactRelativeTime', () => {
  describe('under a minute', () => {
    it.each([
      ['the same instant', 0],
      ['one second', SECOND],
      ['a few seconds', 12 * SECOND],
      ['the last second of the minute', MINUTE - SECOND]
    ])('reads "now" for %s', (_label, ms) => {
      expect(ago(ms)).toBe('now')
    })

    it('reads "now" for a timestamp ahead of the clock', () => {
      expect(ago(-5 * MINUTE)).toBe('now')
    })

    it('reads "now" when either side is not a valid time', () => {
      expect(formatCompactRelativeTime(Number.NaN, NOW)).toBe('now')
      expect(formatCompactRelativeTime(NOW, Number.NaN)).toBe('now')
    })
  })

  describe('minutes', () => {
    it.each([
      [MINUTE, '1m'],
      [35 * MINUTE, '35m'],
      [59 * MINUTE + 59 * SECOND, '59m']
    ])('formats %i ms as %s', (ms, expected) => {
      expect(ago(ms)).toBe(expected)
    })
  })

  describe('hours', () => {
    it.each([
      [HOUR, '1h'],
      [HOUR + 59 * MINUTE, '1h'],
      [2 * HOUR, '2h'],
      [23 * HOUR + 59 * MINUTE, '23h']
    ])('formats %i ms as %s', (ms, expected) => {
      expect(ago(ms)).toBe(expected)
    })
  })

  describe('days', () => {
    it.each([
      [DAY, '1d'],
      [3 * DAY, '3d'],
      [3 * DAY + 23 * HOUR, '3d'],
      [7 * DAY - SECOND, '6d']
    ])('formats %i ms as %s', (ms, expected) => {
      expect(ago(ms)).toBe(expected)
    })
  })

  describe('older posts', () => {
    it.each([
      [7 * DAY, '1w'],
      [15 * DAY, '2w'],
      [27 * DAY, '3w'],
      [30 * DAY - SECOND, '4w'],
      [30 * DAY, '1mo'],
      [59 * DAY, '1mo'],
      [60 * DAY, '2mo'],
      [364 * DAY, '11mo'],
      [365 * DAY, '1y'],
      [600 * DAY, '1y'],
      [800 * DAY, '2y']
    ])('formats %i ms as %s', (ms, expected) => {
      expect(ago(ms)).toBe(expected)
    })
  })

  it('accepts Date objects as well as epoch milliseconds', () => {
    expect(
      formatCompactRelativeTime(new Date(NOW - 2 * HOUR), new Date(NOW))
    ).toBe('2h')
  })

  it('does not depend on the time zone of the runtime', () => {
    // Midnight-crossing: a calendar-date format would disagree between zones,
    // a pure difference cannot.
    const lateEvening = Date.UTC(2026, 9, 1, 23, 30, 0)
    const earlyMorning = Date.UTC(2026, 9, 2, 0, 15, 0)
    expect(formatCompactRelativeTime(lateEvening, earlyMorning)).toBe('45m')
  })
})

// Fri 11 Dec 2026, 23:22 UTC: still Friday in UTC, Saturday in Bangkok (+7).
const LATE_FRIDAY = Date.UTC(2026, 11, 11, 23, 22, 5)

describe('formatDate', () => {
  it('writes the day first with a three-letter month', () => {
    expect(formatDate(LATE_FRIDAY, { timeZone: 'UTC' })).toBe('11 Dec 2026')
  })

  it('never writes the four-letter "Sept"', () => {
    expect(formatDate(Date.UTC(2026, 8, 30), { timeZone: 'UTC' })).toBe(
      '30 Sep 2026'
    )
  })

  it('leaves the year off on request', () => {
    expect(formatDate(LATE_FRIDAY, { timeZone: 'UTC', year: false })).toBe(
      '11 Dec'
    )
  })

  it('reads a named zone', () => {
    expect(formatDate(LATE_FRIDAY, { timeZone: 'Asia/Bangkok' })).toBe(
      '12 Dec 2026'
    )
  })

  it('takes a Date, epoch ms or an ISO string', () => {
    const iso = new Date(LATE_FRIDAY).toISOString()
    expect(formatDate(iso, { timeZone: 'UTC' })).toBe('11 Dec 2026')
    expect(formatDate(new Date(LATE_FRIDAY), { timeZone: 'UTC' })).toBe(
      '11 Dec 2026'
    )
  })

  it('prints a dash for an invalid date', () => {
    expect(formatDate('not a date')).toBe('—')
    expect(formatDateTime(Number.NaN)).toBe('—')
  })

  it('reads the runtime zone when none is given', async () => {
    await withTimeZone('Asia/Bangkok', () => {
      expect(formatDate(LATE_FRIDAY)).toBe('12 Dec 2026')
      expect(formatDateTime(LATE_FRIDAY)).toBe('12 Dec 2026, 06:22')
    })
  })
})

describe('formatDateWithWeekday', () => {
  it('leads with the short weekday', () => {
    expect(formatDateWithWeekday(LATE_FRIDAY, { timeZone: 'UTC' })).toBe(
      'Fri 11 Dec 2026'
    )
    expect(
      formatDateWithWeekday(LATE_FRIDAY, { timeZone: 'UTC', year: false })
    ).toBe('Fri 11 Dec')
  })

  it('takes the weekday of the zone the date is read in', () => {
    expect(
      formatDateWithWeekday(LATE_FRIDAY, { timeZone: 'Asia/Bangkok' })
    ).toBe('Sat 12 Dec 2026')
  })
})

describe('formatDateTime', () => {
  it('adds a 24-hour clock after a comma', () => {
    expect(formatDateTime(LATE_FRIDAY, { timeZone: 'UTC' })).toBe(
      '11 Dec 2026, 23:22'
    )
    expect(
      formatDateTime(Date.UTC(2026, 0, 2, 0, 5), { timeZone: 'UTC' })
    ).toBe('2 Jan 2026, 00:05')
  })

  it('reads a named zone, midnight as 00', () => {
    expect(
      formatDateTime(Date.UTC(2026, 11, 11, 17, 0), {
        timeZone: 'Asia/Bangkok'
      })
    ).toBe('12 Dec 2026, 00:00')
  })
})

describe('formatClockTime', () => {
  it('writes only the 24-hour clock', () => {
    expect(formatClockTime(LATE_FRIDAY, { timeZone: 'UTC' })).toBe('23:22')
    expect(
      formatClockTime(Date.UTC(2026, 11, 11, 17, 5), {
        timeZone: 'Asia/Bangkok'
      })
    ).toBe('00:05')
    expect(formatClockTime(Number.NaN)).toBe('—')
  })
})

describe('formatMonthYear', () => {
  it('writes the short month and the year', () => {
    expect(formatMonthYear(LATE_FRIDAY, { timeZone: 'UTC' })).toBe('Dec 2026')
  })
})

describe('toDateTimeAttribute', () => {
  it('is the ISO instant', () => {
    expect(toDateTimeAttribute(LATE_FRIDAY)).toBe('2026-12-11T23:22:05.000Z')
  })

  it('is left off for an invalid date', () => {
    expect(toDateTimeAttribute('nope')).toBeUndefined()
  })
})
