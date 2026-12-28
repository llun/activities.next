import { z } from 'zod'

import { buildAnnounceActivity } from '@/lib/activities'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { loadStatusAndActor } from '@/lib/jobs/loadStatusAndActor'
import { SEND_ANNOUNCE_JOB_NAME } from '@/lib/jobs/names'
import { filterFederatedUrls } from '@/lib/services/federation/domainPolicy'
import { enqueueDeliveries } from '@/lib/services/federation/enqueueDeliveries'
import { JobHandle } from '@/lib/services/queue/type'
import { StatusType, isBlueskyStatus } from '@/lib/types/domain/status'
import { withSpan } from '@/lib/utils/trace'

export const JobData = z.object({
  actorId: z.string(),
  statusId: z.string()
})

export const sendAnnounceJob: JobHandle = createJobHandle(
  SEND_ANNOUNCE_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'sendAnnounce', {}, async (span) => {
      const { actorId, statusId } = JobData.parse(message.data)
      const { status, actor } = await loadStatusAndActor(database, span, {
        actorId,
        statusId
      })
      if (!status || !actor) {
        span.recordException(new Error('Status or actor not found'))
        return
      }
      // Never federate a local-only boost of a Bluesky post.
      if (isBlueskyStatus(status)) {
        return
      }

      const activity = buildAnnounceActivity({ status })
      if (!activity) {
        span.recordException(new Error('Status is not an Announce'))
        return
      }

      const inboxes = await database.getFollowersInbox({
        targetActorId: actorId
      })
      const federatedInboxes = await filterFederatedUrls(database, inboxes)

      // The receivers fetch the boosted post.
      if (status.type === StatusType.enum.Announce) {
        await database.clearStatusCreatedUnsent({
          statusId: status.originalStatus.id
        })
      }
      await enqueueDeliveries({
        database,
        parentMessageId: message.id,
        actorId: actor.id,
        activity: activity as unknown as Record<string, unknown>,
        inboxes: federatedInboxes,
        span,
        statusId: status.id
      })
    })
  }
)
