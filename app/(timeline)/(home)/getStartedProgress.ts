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
  /** Asked to follow somebody who has not answered, or follows on Bluesky. */
  hasOtherFollow?: boolean
  isEmailConfirmationOn: boolean
}

/**
 * The member's progress, read from the profile the page already loaded, or null
 * once every step is done.
 */
export const getGetStartedProgress = ({
  actor,
  hasOtherFollow = false,
  isEmailConfirmationOn
}: Params): GetStartedProgress | null => {
  const progress: GetStartedProgress = {
    ...(isEmailConfirmationOn && actor.account
      ? { isEmailConfirmed: !isAccountConfirmationPending(actor.account) }
      : null),
    isFollowing: actor.followingCount > 0 || hasOtherFollow,
    hasProfile: Boolean(actor.iconUrl && actor.summary?.trim()),
    hasPosted: actor.statusCount > 0
  }
  return Object.values(progress).every(Boolean) ? null : progress
}
