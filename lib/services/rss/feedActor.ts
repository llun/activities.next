import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import {
  isFederationSigningActor,
  isFederationSigningActorIdUsername
} from '@/lib/services/federation/instanceActor'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import type { Actor } from '@/lib/types/domain/actor'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { normalizeUsername } from '@/lib/utils/normalizeUsername'

/**
 * Whether an actor has public feeds. A feed is fetched anonymously and
 * re-published by readers and aggregators, so it is offered only for a local
 * account's ActivityPub profile that is plainly public: not a remote or
 * Bluesky actor (`isLocalAccountActor`), not the federation signing actor,
 * not suspended or on a disabled account, not an account whose e-mail is
 * unconfirmed, not scheduled for or in deletion, and not moved away. What
 * goes into a feed is decided separately, by the anonymous visibility rules.
 */
export const hasPublicFeeds = (
  actor: Actor | null | undefined
): actor is Actor =>
  isLocalAccountActor(actor) &&
  !isFederationSigningActor(actor) &&
  !isActorModerationBlocked(actor) &&
  !isActorConfirmationPending(actor) &&
  !actor.deletionStatus &&
  !actor.movedTo

/**
 * The local actor behind a feed address on `domain`, or null (a 404). Resolved
 * per served domain, like every `/@user` address: `alice` on one domain is
 * not `alice` on another. A reserved signing-actor name never resolves to a
 * user-owned row (see `OnlyLocalUserGuard`).
 */
export const getFeedActor = async (
  database: Database,
  { username, domain }: { username: string; domain: string }
): Promise<Actor | null> => {
  if (isFederationSigningActorIdUsername(normalizeUsername(username))) {
    return null
  }
  const actor = await database.getActorFromUsername({ username, domain })
  return hasPublicFeeds(actor) ? actor : null
}

// The `[username]` segment of a feed address, bounded like the stored
// `actors.username` column, so an oversized segment is a 404 before any query.
export const FeedUsernameParams = z.object({
  username: z.string().min(1).max(255)
})
