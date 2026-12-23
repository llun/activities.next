import { z } from 'zod'

import { forwardActivity } from '@/lib/activities'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { FORWARD_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { JobHandle } from '@/lib/services/queue/type'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { mapWithConcurrency } from '@/lib/utils/mapWithConcurrency'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'

// Deliveries in flight at once for one forwarded activity. Each request is
// bounded on its own (timeout, response cap), but nothing else bounds how many
// sockets and response buffers a remote sender's one activity can hold open.
export const FORWARD_ACTIVITY_CONCURRENCY = 8

export const ForwardActivityJobData = z.object({
  activity: z.record(z.string(), z.unknown()),
  inboxes: z.string().array(),
  localActorId: z.string().optional()
})

export const forwardActivityJob: JobHandle = createJobHandle(
  FORWARD_ACTIVITY_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'forwardActivity', {}, async (span) => {
      const parsed = ForwardActivityJobData.safeParse(message.data)
      if (!parsed.success) {
        span.recordException(new Error('Malformed forward activity job data'))
        return
      }

      const { activity, inboxes, localActorId } = parsed.data
      const activityId = typeof activity.id === 'string' ? activity.id : ''

      let signingActor: Actor | null | undefined = null
      const localActor = localActorId
        ? await database.getActorFromId({ id: localActorId })
        : null
      if (localActor?.privateKey) signingActor = localActor

      if (!signingActor) {
        signingActor = await getFederationSigningActor(
          database,
          localActor ?? { domain: message.signingDomain }
        )
      }

      if (!signingActor) {
        span.recordException(
          new Error('No signing actor available for inbox forwarding')
        )
        logger.error('No signing actor available for forwardActivityJob')
        return
      }

      span.setAttribute('inbox.forward_targets_count', inboxes.length)
      span.setAttribute('inbox.local_actor_id', localActorId ?? signingActor.id)
      span.setAttribute('inbox.activity_id', activityId)

      await mapWithConcurrency(
        inboxes,
        FORWARD_ACTIVITY_CONCURRENCY,
        async (inbox) => {
          try {
            await forwardActivity({
              signingActor,
              inbox,
              activity
            })
          } catch (error) {
            logger.error({
              err: toLoggableError(error),
              inbox,
              activityId,
              message: 'Failed to forward activity to inbox'
            })
          }
        }
      )
    })
  }
)
