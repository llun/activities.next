import { Database } from '@/lib/database/types'
import { FollowStatus } from '@/lib/types/domain/follow'

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

/**
 * Mastodon's `NotifyService::DismissCondition#domain_blocking?`: the recipient
 * blocked the source account's domain and does not follow the source account.
 * Used by the `poll` and `update` notifiers; the kinds that go through
 * `shouldNotify` keep their own rules.
 */
export const isSourceDomainBlocked = async (
  database: Database,
  {
    recipientId,
    sourceActorId,
    sourceDomain
  }: {
    recipientId: string
    sourceActorId: string
    // The source actor's domain when known; otherwise read from its id.
    sourceDomain?: string | null
  }
): Promise<boolean> => {
  const domain = sourceDomain?.toLowerCase() || hostOf(sourceActorId)
  if (!domain) return false
  if (
    !(await database.isDomainBlockedByActor({ actorId: recipientId, domain }))
  ) {
    return false
  }
  const follow = await database.getAcceptedOrRequestedFollow({
    actorId: recipientId,
    targetActorId: sourceActorId
  })
  return follow?.status !== FollowStatus.enum.Accepted
}
