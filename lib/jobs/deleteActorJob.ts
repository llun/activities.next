import { SpanStatusCode } from '@opentelemetry/api'
import { z } from 'zod'

import { deleteActor } from '@/lib/activities'
import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import {
  MAX_CONCURRENT_DELIVERY_PUBLICATIONS,
  runWithConcurrencyLimit
} from '@/lib/jobs/sendNoteJob'
import { purgeAccountArchives } from '@/lib/services/accountArchive/purge'
import { purgeActorAccountImports } from '@/lib/services/accountImport/purge'
import { revokeBlueskyAccess } from '@/lib/services/bluesky/revoke'
import { getServedLinkDomain } from '@/lib/services/domains/localDomains'
import { sendMail } from '@/lib/services/email'
import { resolveEmailIdentity } from '@/lib/services/email/sender'
import { buildActorDeletedEmail } from '@/lib/services/email/templates/actorDeleted'
import { rethrowIfFederationPolicyUnavailable } from '@/lib/services/federation/policyUnavailable'
import { getFederatedStatusDeliveryInboxes } from '@/lib/services/federation/statusDelivery'
import { purgeActorPdsBlobs } from '@/lib/services/pds/blobStorage'
import { getQueue } from '@/lib/services/queue'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'

import { createJobHandle } from './createJobHandle'
import { DELETE_ACTOR_JOB_NAME } from './names'

const DeleteActorJobData = z.object({
  actorId: z.string(),
  // The `deletionScheduledAt` (epoch ms) the job was queued for. A job whose
  // value no longer matches the actor's was made obsolete by a cancel followed
  // by a new schedule, and is discarded.
  scheduledAt: z.number().optional()
})

// Tell remote servers the account is gone, so they drop its profile, posts
// and follow relationships instead of keeping a copy that only expires when
// a fetch finally answers 410. Reaches followers and accepted relays, the
// audience Mastodon uses. The Delete must be signed with the actor's key,
// which `deleteActorData` removes with the row, so the sends happen in this job
// rather than as queued deliveries that would find no key on retry.
// Best effort: a failure is logged and never stops the local deletion, except
// an undecidable policy, which waits for the retry (see the catch below).
//
// The sends share a wall-clock budget: a hosted queue (QStash allows 30s)
// cuts the job off at its deadline and retries it from the top, so a fan-out
// that never fits would keep the account from ever being deleted. Inboxes not
// reached before the budget runs out are skipped; each send still in flight
// ends within its own request timeout.
export const ACTOR_DELETION_FEDERATION_BUDGET_MS = 15_000

const federateActorDeletion = async (
  database: Database,
  actor: Actor,
  dueAt: number | null
) => {
  if (!actor.privateKey) return
  const deadline = Date.now() + ACTOR_DELETION_FEDERATION_BUDGET_MS
  try {
    const [inboxes, localFollows] = await Promise.all([
      getFederatedStatusDeliveryInboxes({
        database,
        currentActor: actor,
        status: { to: [ACTIVITY_STREAM_PUBLIC], cc: [actor.followersUrl] }
      }),
      database.getLocalFollowersForActorId({ targetActorId: actor.id })
    ])
    // A local follower's inbox is this server. Delivering there would run the
    // inbound actor delete on the row this job is still emptying.
    const localInboxes = new Set(
      localFollows.flatMap((follow) =>
        [follow.inbox, follow.sharedInbox].filter(Boolean)
      )
    )
    const remoteInboxes = inboxes.filter((inbox) => !localInboxes.has(inbox))
    const results = await runWithConcurrencyLimit(
      remoteInboxes,
      MAX_CONCURRENT_DELIVERY_PUBLICATIONS,
      async (inbox) => {
        if (Date.now() >= deadline) return 'skipped' as const
        return deleteActor({ currentActor: actor, inbox })
      }
    )
    const delivered = results.filter(
      (result) => result.status === 'fulfilled' && result.value === true
    ).length
    const skipped = results.filter(
      (result) => result.status === 'fulfilled' && result.value === 'skipped'
    ).length
    logger.info({
      message: 'Federated actor deletion',
      actorId: actor.id,
      inboxCount: remoteInboxes.length,
      deliveredCount: delivered,
      skippedCount: skipped
    })
  } catch (err) {
    // A queue retries the job, and the sweep retries a delayed deletion, from
    // the still-scheduled row. Under NoQueue an immediate deletion has neither,
    // so it goes ahead without its fan-out, as on a send failure.
    if (!(getQueue().runsInline && dueAt === null)) {
      rethrowIfFederationPolicyUnavailable(err)
    }
    logger.error({
      message: 'Failed to federate actor deletion',
      actorId: actor.id,
      err: toLoggableError(err)
    })
  }
}

export const deleteActorJob = createJobHandle(
  DELETE_ACTOR_JOB_NAME,
  async (database, message) => {
    return withSpan('job', 'deleteActor', {}, async (span) => {
      logger.info({
        message: 'Delete actor job started',
        messageId: message.id,
        data: message.data
      })

      let data
      try {
        data = DeleteActorJobData.parse(message.data)
      } catch (err) {
        logger.error({
          message: 'Invalid delete actor job data',
          messageId: message.id,
          data: message.data,
          err: toLoggableError(err)
        })
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: 'Invalid job data'
        })
        span.recordException(
          err instanceof Error ? err : new Error(String(err))
        )
        throw err
      }

      const { actorId } = data
      span.setAttribute('actorId', actorId)
      logger.info({
        message: 'Processing delete actor job',
        actorId
      })

      // Get the actor before deletion to use for email
      let actor
      try {
        actor = await database.getActorFromId({ id: actorId })
        logger.debug({
          message: 'Retrieved actor for deletion',
          actorId,
          found: !!actor
        })
      } catch (err) {
        logger.error({
          message: 'Failed to get actor for deletion',
          actorId,
          err: toLoggableError(err)
        })
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: 'Failed to get actor'
        })
        span.recordException(
          err instanceof Error ? err : new Error(String(err))
        )
        throw err
      }

      if (!actor) {
        logger.warn({
          message: 'Actor not found for deletion job',
          actorId
        })
        span.setStatus({ code: SpanStatusCode.OK, message: 'Actor not found' })
        return
      }

      // Check if deletion was cancelled before proceeding
      if (actor.deletionStatus !== 'scheduled') {
        logger.info({
          message: 'Actor deletion was cancelled or already processed',
          actorId,
          currentStatus: actor.deletionStatus
        })
        span.setStatus({
          code: SpanStatusCode.OK,
          message: 'Deletion cancelled or processed'
        })
        return
      }

      // A delayed deletion must not run before its time: a job can be delivered
      // early (clock skew, a manual replay), and one queued for an earlier
      // schedule must not carry out a later one. Immediate deletions have no
      // `deletionScheduledAt` and fall straight through.
      const deletionStatus = await database.getActorDeletionStatus({
        id: actorId
      })
      const dueAt = deletionStatus?.scheduledAt ?? null
      if (
        data.scheduledAt !== undefined &&
        dueAt !== null &&
        // A second of slack: the stored time need not round-trip to the ms.
        Math.abs(data.scheduledAt - dueAt) > 1000
      ) {
        logger.info({
          message: 'Delete actor job superseded by a newer schedule',
          actorId,
          jobScheduledAt: data.scheduledAt,
          currentScheduledAt: dueAt
        })
        span.setStatus({ code: SpanStatusCode.OK, message: 'Superseded' })
        return
      }
      if (dueAt !== null && dueAt > Date.now()) {
        const queue = getQueue()
        logger.info({
          message: 'Delete actor job arrived before the scheduled time',
          actorId,
          scheduledAt: dueAt
        })
        // A real queue can run it again at the right time. The in-process queue
        // cannot, but then only the sweep publishes jobs, and only once due.
        if (!queue.runsInline) {
          await queue.publish({
            id: `${message.id}:early:${dueAt}`,
            name: DELETE_ACTOR_JOB_NAME,
            data: { actorId, scheduledAt: dueAt },
            delaySeconds: Math.max(1, Math.ceil((dueAt - Date.now()) / 1000))
          })
        }
        span.setStatus({ code: SpanStatusCode.OK, message: 'Not yet due' })
        return
      }

      // Federate while the row is still `scheduled`: a worker that dies during
      // the sends is retried from here, whereas one marked `deleting` would be
      // skipped by the status check above and never finish. A repeated Delete
      // is a no-op for the receiver.
      await federateActorDeletion(database, actor, dueAt)

      // The sends take a while, and a cancel landing meanwhile must still win
      // over the local delete.
      const statusAfterFederation = await database.getActorDeletionStatus({
        id: actorId
      })
      if (statusAfterFederation?.status !== 'scheduled') {
        logger.info({
          message: 'Actor deletion was cancelled while federating',
          actorId,
          currentStatus: statusAfterFederation?.status ?? null
        })
        span.setStatus({
          code: SpanStatusCode.OK,
          message: 'Deletion cancelled or processed'
        })
        return
      }

      // Store email for notification before deletion
      // Only a local profile's account hears about it or loses its exports: an
      // account-owned Bluesky actor is not one of the account's profiles.
      const localAccount = isLocalAccountActor(actor) ? actor.account : null
      const accountEmail = localAccount?.email
      logger.debug({
        message: 'Actor email for notification',
        actorId,
        hasEmail: !!accountEmail
      })

      // The last actor of an account takes the account's data exports with it.
      // The files go first, and before the actor is marked `deleting`: a failure
      // here is retried from `scheduled`, whereas a `deleting` actor is skipped.
      const ownerAccountId = localAccount?.id
      if (ownerAccountId) {
        const siblings = await database.getActorsForAccount({
          accountId: ownerAccountId
        })
        if (siblings.every((sibling) => sibling.id === actorId)) {
          await purgeAccountArchives({
            database,
            accountId: ownerAccountId
          })
        }
      }

      // The actor's import uploads are personal data the import rows point at;
      // they go the same way as the exports above, before the actor is marked
      // `deleting`, so a failure here is retried from `scheduled`.
      await purgeActorAccountImports({ database, actorId })

      // The linked Bluesky grant stops being used here; revoke it before the
      // rows go. Best effort: it never throws and stops at its own deadline.
      try {
        const blueskyAccount = await database.getBlueskyAccount({ actorId })
        if (blueskyAccount && blueskyAccount.authType !== 'hosted') {
          await revokeBlueskyAccess(database, actor, blueskyAccount)
        }
      } catch (error) {
        logger.warn({
          message:
            'Bluesky grant could not be revoked before deleting the actor',
          actorId,
          err: toLoggableError(error)
        })
      }

      // Delete raw PDS blob files before the actor is marked `deleting` so any
      // storage error retries while `pds_blobs` rows still identify the keys.
      await purgeActorPdsBlobs({ database, actorId })

      // Mark actor as deleting
      try {
        await database.startActorDeletion({ actorId })
        logger.info({
          message: 'Marked actor as deleting',
          actorId
        })
      } catch (err) {
        logger.error({
          message: 'Failed to mark actor as deleting',
          actorId,
          err: toLoggableError(err)
        })
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: 'Failed to start deletion'
        })
        span.recordException(
          err instanceof Error ? err : new Error(String(err))
        )
        throw err
      }

      // Delete all actor data
      try {
        await database.deleteActorData({ actorId })
        logger.info({
          message: 'Deleted actor data',
          actorId
        })
      } catch (err) {
        logger.error({
          message: 'Failed to delete actor data',
          actorId,
          err: toLoggableError(err)
        })
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: 'Failed to delete actor data'
        })
        span.recordException(
          err instanceof Error ? err : new Error(String(err))
        )
        throw err
      }

      // Two actors of one account deleted at the same time each saw the other
      // still there before; whichever finishes last finds the account empty.
      if (ownerAccountId) {
        try {
          const remaining = await database.getActorsForAccount({
            accountId: ownerAccountId
          })
          if (remaining.length === 0) {
            await purgeAccountArchives({
              database,
              accountId: ownerAccountId
            })
          }
        } catch (err) {
          logger.error({
            message: 'Failed to remove the account exports after deletion',
            actorId,
            err: toLoggableError(err)
          })
        }
      }

      // Send email notification
      if (accountEmail) {
        const config = getConfig()
        if (config.email) {
          try {
            // The admin can leave the instance contact address blank, in which
            // case the notice falls back to naming no address rather than
            // pointing the user at the no-reply sender.
            const { instance } = await getResolvedServerSettings(database)
            const { brand, from, contactEmail } = await resolveEmailIdentity(
              database,
              getServedLinkDomain(actor.domain)
            )
            const email = buildActorDeletedEmail({
              recipient: actor,
              recipientEmail: accountEmail,
              // The domain's own contact, else the server's.
              contactEmail: contactEmail || instance.contactEmail || undefined,
              brand
            })
            await sendMail({
              from,
              to: [accountEmail],
              subject: email.subject,
              content: { text: email.text, html: email.html }
            })
            // The address itself is never logged: it is personal data, and
            // the actor id already identifies the notification.
            logger.info({
              message: 'Sent actor deletion email notification',
              actorId
            })
          } catch (err) {
            logger.error({
              message: 'Failed to send actor deletion email notification',
              actorId,
              err: toLoggableError(err)
            })
            // Don't fail the job if email fails
          }
        }
      }

      logger.info({
        message: 'Delete actor job completed successfully',
        actorId
      })
      span.setStatus({ code: SpanStatusCode.OK })
    })
  }
)
