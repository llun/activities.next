import { applyBlock } from '@/lib/actions/applyBlock'
import { recordActorIfNeeded } from '@/lib/actions/utils'
import { Database } from '@/lib/database/types'
import { Block as BlockActivity } from '@/lib/types/activitypub'
import { isSameActivityPubOrigin } from '@/lib/utils/activitypub'

const getObjectId = (object: BlockActivity['object']) =>
  typeof object === 'string' ? object : object.id

interface ApplyRemoteBlockParams {
  database: Database
  activity: BlockActivity
  targetActorId: string
  signingDomain?: string
}

export const applyRemoteBlock = async ({
  database,
  activity,
  targetActorId,
  signingDomain
}: ApplyRemoteBlockParams) => {
  if (getObjectId(activity.object) !== targetActorId) return null
  // Stored as the block's unique uri, so it must be the actor's own to name: an
  // id on another server would take the uri that server's Block arrives with.
  if (!isSameActivityPubOrigin(activity.id, activity.actor)) return null

  const actor = await recordActorIfNeeded({
    actorId: activity.actor,
    database,
    signingActor: { domain: signingDomain }
  })
  if (!actor) return null

  return applyBlock({
    database,
    actorId: actor.id,
    targetActorId,
    uri: activity.id
  })
}
