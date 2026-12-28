import { isAccountConfirmationPending } from '@/lib/services/guards/accountState'
import type { Actor } from '@/lib/types/domain/actor'

/** Which steps of the Timeline's Get started list are done. */
export interface GetStartedProgress {
  /** Absent where the server confirms no addresses, so there is no such step. */
  isEmailConfirmed?: boolean
  isFollowing: boolean
  hasProfile: boolean
  hasPosted: boolean
}

interface Params {
  actor: Pick<
    Actor,
    'account' | 'followingCount' | 'iconUrl' | 'statusCount' | 'summary'
  >
  isHidden?: boolean
  isEmailConfirmationOn: boolean
}

/**
 * The member's progress, read from the profile the page already loaded (no
 * query), or null when there is no list to show: hidden, or every step done.
 */
export const getGetStartedProgress = ({
  actor,
  isHidden = false,
  isEmailConfirmationOn
}: Params): GetStartedProgress | null => {
  if (isHidden) return null

  const progress: GetStartedProgress = {
    ...(isEmailConfirmationOn && actor.account
      ? { isEmailConfirmed: !isAccountConfirmationPending(actor.account) }
      : null),
    isFollowing: actor.followingCount > 0,
    hasProfile: Boolean(actor.iconUrl || actor.summary?.trim()),
    hasPosted: actor.statusCount > 0
  }
  return Object.values(progress).every(Boolean) ? null : progress
}
