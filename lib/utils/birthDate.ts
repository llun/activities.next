// The account's private birth date, as the `YYYY-MM-DD` text the `accounts`
// table stores. Pure and dependency-free so both the settings route and the
// PDS's computed `declaredAgePref` read it the same way. Dates are compared in
// UTC: the value is a calendar date with no time, so a server timezone must not
// shift it.

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

export type BirthDateParts = { year: number; month: number; day: number }

export type DeclaredAge = {
  isOverAge13: boolean
  isOverAge16: boolean
  isOverAge18: boolean
}

/** The parts of a real `YYYY-MM-DD` calendar date, or null for anything else. */
export const parseBirthDate = (value: string): BirthDateParts | null => {
  const match = DATE_PATTERN.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  // Date.UTC rolls an impossible day (Feb 30) into the next month and maps a
  // year below 100 into the 1900s, so the round-trip is what proves the input.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

const utcToday = (now: Date): BirthDateParts => ({
  year: now.getUTCFullYear(),
  month: now.getUTCMonth() + 1,
  day: now.getUTCDate()
})

const isAfter = (a: BirthDateParts, b: BirthDateParts): boolean =>
  a.year !== b.year
    ? a.year > b.year
    : a.month !== b.month
      ? a.month > b.month
      : a.day > b.day

/**
 * A birth date the settings route accepts: a real calendar date, not in the
 * future, and not before 1900-01-01.
 */
export const isValidBirthDate = (value: string, now: Date): boolean => {
  const parsed = parseBirthDate(value)
  if (!parsed) return false
  if (parsed.year < 1900) return false
  return !isAfter(parsed, utcToday(now))
}

/**
 * The age flags the reference PDS derives from a stored birth date: whole years
 * since it, one fewer until the birthday has come this year. A Feb 29 birthday
 * counts from Mar 1 in a non-leap year, as the reference does. Null for a value
 * that is not a real date.
 */
export const declaredAgeFromBirthDate = (
  value: string,
  now: Date
): DeclaredAge | null => {
  const parsed = parseBirthDate(value)
  if (!parsed) return null
  const today = utcToday(now)
  let age = today.year - parsed.year
  if (
    today.month < parsed.month ||
    (today.month === parsed.month && today.day < parsed.day)
  ) {
    age--
  }
  return {
    isOverAge13: age >= 13,
    isOverAge16: age >= 16,
    isOverAge18: age >= 18
  }
}
