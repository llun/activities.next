import type { Database } from '@/lib/database/types'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import type { Actor } from '@/lib/types/domain/actor'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'

/**
 * Whether `actor` can be the contact of `domain`: a confirmed local profile
 * whose handle is on it, not moved away, suspended, disabled or being deleted.
 * Read again on every use, since a stored contact can become any of those
 * later.
 */
export const canBeDomainContact = (
  actor: Actor | null | undefined,
  domain: string
): actor is Actor =>
  isLocalAccountActor(actor) &&
  actor.domain.toLowerCase() === domain &&
  !actor.deletionStatus &&
  !actor.movedTo &&
  !isActorModerationBlocked(actor) &&
  !isActorConfirmationPending(actor)

/** The usable contact profile set on `domain`'s row, or null. */
export const getDomainContactProfile = async (
  database: Pick<Database, 'getServedDomain' | 'getActorFromId'>,
  domain: string
): Promise<Actor | null> => {
  const row = await database.getServedDomain({ domain })
  if (!row?.contactActorId) return null
  const actor = await database.getActorFromId({ id: row.contactActorId })
  return canBeDomainContact(actor, domain) ? actor : null
}
