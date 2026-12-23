const DAY_MS = 24 * 60 * 60 * 1000

const NEW_ACCOUNT_DAYS = 7
export const NEW_ACCOUNT_POSTS = 5
const ESTABLISHED_DAYS = 30
const ESTABLISHED_PAID_PERIODS = 2
/** How long a moderator's action against the account keeps it a level lower. */
export const SANCTION_DAYS = 30

/**
 * How far an account on a plan is trusted, from what the server already
 * knows about it:
 * - 0: new (its first 7 days and first 5 posts), or its email is unconfirmed;
 * - 1: past that;
 * - 2: 30 days old and paid for a second period.
 *
 * A moderator's action against one of its profiles takes one level off for 30
 * days.
 */
export type TrustLevel = 0 | 1 | 2

export type TrustSignals = {
  accountCreatedAt: number
  emailVerified: boolean
  // Its own posts and polls; boosts do not count.
  postCount: number
  paidPeriods: number
  // The latest moderator action against the account, null when there is none.
  sanctionedAt: number | null
}

const getEarnedLevel = (signals: TrustSignals, now: number): TrustLevel => {
  const days = (now - signals.accountCreatedAt) / DAY_MS
  if (
    !signals.emailVerified ||
    days < NEW_ACCOUNT_DAYS ||
    signals.postCount < NEW_ACCOUNT_POSTS
  ) {
    return 0
  }
  return days >= ESTABLISHED_DAYS &&
    signals.paidPeriods >= ESTABLISHED_PAID_PERIODS
    ? 2
    : 1
}

export const getTrustLevel = (
  signals: TrustSignals,
  now: number
): TrustLevel => {
  const level = getEarnedLevel(signals, now)
  const sanctioned =
    signals.sanctionedAt !== null &&
    now - signals.sanctionedAt < SANCTION_DAYS * DAY_MS
  return sanctioned && level > 0 ? ((level - 1) as TrustLevel) : level
}
