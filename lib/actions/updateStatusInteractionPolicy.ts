import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { enqueueBlueskyPostgateSync } from '@/lib/services/bluesky/postgate'
import { getQueue } from '@/lib/services/queue'
import { Actor } from '@/lib/types/domain/actor'
import {
  QuoteApprovalPolicy,
  Status,
  StatusType
} from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { withSpan } from '@/lib/utils/trace'

interface UpdateStatusInteractionPolicyFromUserInput {
  statusId: string
  currentActor: Actor
  quoteApprovalPolicy: QuoteApprovalPolicy
  publish?: boolean
  status?: Status
  database: Database
  operationId?: string
}

/**
 * Set who may quote a status (Mastodon `PUT /statuses/:id/interaction_policy`).
 * Author-only. Rewrites `quoteApprovalPolicy` in the content blob WITHOUT
 * recording an edit (no status_history / no `edited_at` bump — see
 * `updateStatusQuoteApprovalPolicy`), then re-federates the note so the
 * advertised `interactionPolicy.canQuote` refreshes. Returns the updated status,
 * or null when the caller is not the local author of a Note/Poll.
 */
export const updateStatusInteractionPolicyFromUserInput = async ({
  statusId,
  currentActor,
  quoteApprovalPolicy,
  publish = true,
  status: preloadedStatus,
  database,
  operationId
}: UpdateStatusInteractionPolicyFromUserInput): Promise<Status | null> =>
  withSpan(
    'actions',
    'updateStatusInteractionPolicyFromUser',
    { statusId },
    async () => {
      const status = preloadedStatus ?? (await database.getStatus({ statusId }))
      if (
        !status ||
        status.id !== statusId ||
        status.actorId !== currentActor.id ||
        (status.type !== StatusType.enum.Note &&
          status.type !== StatusType.enum.Poll)
      ) {
        return null
      }

      const updatedStatus = await database.updateStatusQuoteApprovalPolicy({
        statusId,
        quoteApprovalPolicy
      })
      if (!updatedStatus) {
        return null
      }

      if (publish) {
        const effectiveOperationId = operationId ?? crypto.randomUUID()
        await getQueue().publish({
          id: getHashFromString(
            `${statusId}#interaction-policy:${effectiveOperationId}`
          ),
          name: SEND_UPDATE_NOTE_JOB_NAME,
          data: { actorId: currentActor.id, statusId }
        })
      }

      // The Bluesky copy, when there is one, takes the new setting too.
      await enqueueBlueskyPostgateSync(database, statusId)

      return updatedStatus
    }
  )
