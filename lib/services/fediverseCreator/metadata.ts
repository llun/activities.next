import type { Metadata } from 'next'

import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import type { Actor } from '@/lib/types/domain/actor'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'

export const FEDIVERSE_CREATOR_META_NAME = 'fediverse:creator'

/**
 * A profile this server hosts that anyone may be shown as an author: local
 * (never a remote or Bluesky actor), and not suspended, disabled, unconfirmed,
 * deleting or moved. The fediverse:creator meta and the post embed both stand
 * on it.
 */
export const isPublicLocalProfile = (actor: Actor | null | undefined) =>
  Boolean(
    actor &&
    isLocalAccountActor(actor) &&
    !isActorModerationBlocked(actor) &&
    !isActorConfirmationPending(actor) &&
    !actor.deletionStatus &&
    !actor.movedTo
  )

/**
 * The `<meta name="fediverse:creator" content="@user@domain">` a profile or
 * status page of a profile this server hosts carries, as Next metadata
 * (`other`), so a fediverse server that previews the page credits its author.
 * Only for an `isPublicLocalProfile` actor. The handle is the actor's own
 * current one, never the path's spelling of it.
 */
export const getFediverseCreatorMetadata = (
  actor: Actor | null | undefined
): Pick<Metadata, 'other'> => {
  if (!actor || !isPublicLocalProfile(actor)) return {}
  return {
    other: {
      [FEDIVERSE_CREATOR_META_NAME]: `@${actor.username}@${actor.domain}`
    }
  }
}
