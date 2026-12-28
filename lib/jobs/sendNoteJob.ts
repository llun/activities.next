import { z } from 'zod'

import { CreateStatus } from '@/lib/activities/createStatus'
import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { loadStatusAndActor } from '@/lib/jobs/loadStatusAndActor'
import { SEND_NOTE_JOB_NAME } from '@/lib/jobs/names'
import {
  MAX_CONCURRENT_DELIVERY_PUBLICATIONS,
  enqueueDeliveries,
  getDeliveryJobId,
  runWithConcurrencyLimit
} from '@/lib/services/federation/enqueueDeliveries'
import { getStatusCommunityActorId } from '@/lib/services/federation/replyCommunity'
import { getFederatedStatusDeliveryInboxes } from '@/lib/services/federation/statusDelivery'
import { JobHandle } from '@/lib/services/queue/type'
import { CreateAction } from '@/lib/types/activitypub/activities'
import { StatusType, isBlueskyStatus } from '@/lib/types/domain/status'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getNoteFromStatus } from '@/lib/utils/getNoteFromStatus'
import { withSpan } from '@/lib/utils/trace'

export {
  MAX_CONCURRENT_DELIVERY_PUBLICATIONS,
  getDeliveryJobId,
  runWithConcurrencyLimit
}

export const JobData = z.object({
  actorId: z.string(),
  statusId: z.string()
})

export const sendNoteJob: JobHandle = createJobHandle(
  SEND_NOTE_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'sendNote', {}, async (span) => {
      const { actorId, statusId } = JobData.parse(message.data)
      const { status, actor } = await loadStatusAndActor(database, span, {
        actorId,
        statusId
      })

      if (!status || !actor) {
        span.recordException(new Error('Status or actor not found'))
        return
      }
      if (isBlueskyStatus(status) || isBlueskyId(status.id)) {
        return
      }

      if (
        status.type !== StatusType.enum.Note &&
        status.type !== StatusType.enum.Poll
      ) {
        span.recordException(new Error('Failed to get note from status'))
        return
      }

      const audience = await getStatusCommunityActorId({ database, status })
      const note = getNoteFromStatus(status, { audience })
      if (!note) {
        span.recordException(new Error('Failed to get note from status'))
        return
      }

      const federatedInboxes = await getFederatedStatusDeliveryInboxes({
        database,
        currentActor: actor,
        status
      })

      const activity: CreateStatus = {
        '@context': NOTE_ACTIVITY_CONTEXT,
        id: note.id,
        type: CreateAction,
        actor: note.attributedTo,
        published: note.published,
        to: note.to,
        cc: note.cc,
        ...(audience ? { audience } : null),
        object: note
      }

      // Other servers also fetch the posts this one answers or quotes.
      for (const id of [
        status.id,
        status.reply,
        status.quote?.quotedStatusId
      ]) {
        if (id) await database.clearStatusCreatedUnsent({ statusId: id })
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
