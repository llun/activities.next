import type { BillingPlan } from '@/lib/services/billing/plans'

import type { TrustLevel } from './trustLevel'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export type LimitWindow = { limit: number; windowMs: number }

/**
 * How often an account on a plan may do something. Accounts without a plan
 * have none of these. A list of windows has to allow the action in each one.
 * "Strangers" are people who do not follow the author.
 */
export type ActionLimits = {
  /** Posts, polls, scheduled posts and edits. */
  posts: LimitWindow[]
  /** Boosts, likes and reactions together. */
  interactions: LimitWindow[]
  mediaUploads: LimitWindow[]
  follows: LimitWindow[]
  /**
   * How many people a profile may follow at once: `base`, or `perFollower`
   * times its followers when that is more.
   */
  following: { base: number; perFollower: number }
  strangerMentions: { perPost: number; windows: LimitWindow[] }
  /** Direct posts to strangers, none before the account is `afterMs` old. */
  strangerDirects: { afterMs: number; windows: LimitWindow[] }
  /** Null: as many as fit. */
  links: { perPost: number; windows: LimitWindow[] } | null
}

const perDay = (limit: number): LimitWindow => ({ limit, windowMs: DAY_MS })
const perHour = (limit: number): LimitWindow => ({ limit, windowMs: HOUR_MS })

const NEW_SHARED_LIMITS: ActionLimits = {
  posts: [perHour(10), perDay(40)],
  interactions: [perHour(30)],
  mediaUploads: [perDay(10)],
  follows: [perHour(15), perDay(40)],
  following: { base: 500, perFollower: 0 },
  strangerMentions: { perPost: 2, windows: [perDay(5)] },
  strangerDirects: { afterMs: DAY_MS, windows: [perDay(3)] },
  links: { perPost: 1, windows: [perDay(5)] }
}

const SHARED_LIMITS: ActionLimits = {
  posts: [perHour(30), perDay(150)],
  interactions: [perHour(100)],
  mediaUploads: [{ limit: 30, windowMs: 30 * MINUTE_MS }, perDay(100)],
  follows: [perDay(100)],
  following: { base: 2_000, perFollower: 0 },
  strangerMentions: { perPost: 5, windows: [perDay(30)] },
  strangerDirects: { afterMs: 0, windows: [perDay(20)] },
  links: null
}

// Mastodon's own limits, where it has one.
const DOMAIN_LIMITS: ActionLimits = {
  posts: [{ limit: 300, windowMs: 3 * HOUR_MS }],
  interactions: [{ limit: 300, windowMs: 5 * MINUTE_MS }],
  mediaUploads: [{ limit: 30, windowMs: 30 * MINUTE_MS }],
  follows: [perDay(400)],
  following: { base: 7_500, perFollower: 1.1 },
  strangerMentions: { perPost: 10, windows: [perDay(100)] },
  strangerDirects: { afterMs: 0, windows: [perDay(50)] },
  links: null
}

export const getPlanActionLimits = (
  plan: BillingPlan,
  trustLevel: TrustLevel
): ActionLimits => {
  if (plan === 'domain') return DOMAIN_LIMITS
  return trustLevel === 0 ? NEW_SHARED_LIMITS : SHARED_LIMITS
}
