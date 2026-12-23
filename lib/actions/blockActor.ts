import { randomUUID } from 'node:crypto'

import { applyBlock } from '@/lib/actions/applyBlock'
import {
  BlockedFederationDomainError,
  recordActorIfNeeded
} from '@/lib/actions/utils'
import { Database } from '@/lib/database/types'
import { SEND_BLOCK_JOB_NAME } from '@/lib/jobs/names'
import { enqueueBlueskyRelationSync } from '@/lib/services/bluesky/moderation'
import { getQueue } from '@/lib/services/queue'
import { Actor } from '@/lib/types/domain/actor'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

export type BlockActorResult =
  | { type: 'forbidden' }
  | { type: 'not-found' }
  | { type: 'ok'; targetActorId: string }

/**
 * The block flow behind POST /api/v1/accounts/:id/block, shared with the bulk
 * import: record the target, block it and queue the federated Block.
 */
export const blockActor = async ({
  database,
  currentActor,
  requestedActorId
}: {
  database: Database
  currentActor: Actor
  requestedActorId: string
}): Promise<BlockActorResult> => {
  // The recorded row's id, which differs from the requested one when the
  // request named an alias URL (recordActorIfNeeded keys rows on the id the
  // actor's origin names).
  let targetActorId = requestedActorId
  if (requestedActorId !== currentActor.id) {
    let targetActor
    try {
      // Blocking a stored actor must remain possible when its server is
      // unreachable or instance federation policy has since disabled it.
      targetActor =
        (await database.getActorFromId({ id: requestedActorId })) ??
        (await recordActorIfNeeded({
          actorId: requestedActorId,
          database,
          signingActor: currentActor
        }))
    } catch (error) {
      if (error instanceof BlockedFederationDomainError) {
        return { type: 'forbidden' }
      }
      throw error
    }
    if (!targetActor) return { type: 'not-found' }
    targetActorId = targetActor.id
  }

  if (targetActorId !== currentActor.id) {
    const blockId = randomUUID()
    const uri = `${currentActor.id}#blocks/${blockId}`
    const block = await applyBlock({
      database,
      actorId: currentActor.id,
      targetActorId,
      uri
    })

    // A Bluesky account has no ActivityPub inbox: the block goes to the
    // linked Bluesky account instead, when there is one.
    if (isBlueskyId(targetActorId)) {
      await enqueueBlueskyRelationSync(
        database,
        currentActor.id,
        targetActorId,
        'block'
      )
      return { type: 'ok', targetActorId }
    }
    getQueue()
      .publish({
        id: getHashFromString(block.uri),
        name: SEND_BLOCK_JOB_NAME,
        data: {
          actorId: currentActor.id,
          targetActorId,
          uri: block.uri
        }
      })
      .catch((error) => {
        logger.warn({
          message: 'Failed to queue block federation',
          actorId: currentActor.id,
          targetActorId,
          error
        })
      })
  }

  return { type: 'ok', targetActorId }
}
