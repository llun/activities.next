// How many accounts a domain that sells a plan takes in 24 hours, so that
// nobody can fill it with sign-ups they never pay for. Free domains have no
// such limit. Pure data: client components may import it.

/** What applies until an admin sets the domain's own number. */
export const DEFAULT_DAILY_SIGN_UPS = 50
export const MAX_DAILY_SIGN_UPS = 10_000

const DAY_MS = 24 * 60 * 60 * 1000

/** From when sign-ups count towards today's number (epoch ms). */
export const getSignUpWindowStart = (now: number = Date.now()): number =>
  now - DAY_MS
