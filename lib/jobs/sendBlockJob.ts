import { z } from 'zod'

import { block } from '@/lib/activities'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SEND_BLOCK_JOB_NAME } from '@/lib/jobs/names'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { JobHandle } from '@/lib/services/queue/type'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { withSpan } from '@/lib/utils/trace'

export const JobData = z.object({
  actorId: z.string(),
  targetActorId: z.string(),
  uri: z.string()
})

export const sendBlockJob: JobHandle = createJobHandle(
  SEND_BLOCK_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'sendBlock', {}, async (span) => {
      const { actorId, targetActorId, uri } = JobData.parse(message.data)
      span.setAttribute('actorId', actorId)
      span.setAttribute('targetActorId', targetActorId)
      span.setAttribute('uri', uri)

      // A Bluesky account has no ActivityPub inbox: the block stays local.
      if (isBlueskyId(targetActorId)) return
      if (!(await canFederateWithDomain(database, targetActorId))) {
        return
      }

      const currentActor = await database.getActorFromId({ id: actorId })
      if (!currentActor) {
        span.recordException(new Error('Actor not found'))
        return
      }
      const signingActor = await getFederationSigningActor(
        database,
        currentActor
      )

      const currentBlock = await database.getBlock({
        actorId,
        targetActorId
      })
      // Skip stale Block jobs after unblock or re-block; the latest persisted block owns federation.
      if (currentBlock?.uri !== uri) {
        return
      }

      const result = await block({
        uri,
        currentActor,
        targetActorId,
        signingActor
      })
      if (!result.ok) {
        const error = new Error('Failed to send Block')
        span.recordException(error)
        throw error
      }
    })
  }
)
