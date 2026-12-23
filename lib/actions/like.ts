import { recordActorIfNeeded } from '@/lib/actions/utils'
import { LikeStatus } from '@/lib/activities/likeAction'
import { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildLikeEmail } from '@/lib/services/email/templates/like'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { shouldCreateNotification } from '@/lib/services/notifications/shouldNotify'
import { NotificationType } from '@/lib/types/database/operations'
import { getOriginalStatus } from '@/lib/types/domain/status'
import { isBlueskyId, isLocalAccountActor } from '@/lib/utils/blueskyId'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

interface LikeRequestParams {
  activity: LikeStatus
  database: Database
  signingDomain?: string
}

export const likeRequest = async ({
  activity,
  database,
  signingDomain
}: LikeRequestParams) => {
  const request = activity as LikeStatus
  const statusId =
    typeof request.object === 'string' ? request.object : request.object.id
  // An ActivityPub Like cannot target a Bluesky post.
  if (isBlueskyId(statusId)) return

  const inserted = await database.createLike({
    statusId,
    actorId: request.actor
  })

  try {
    await recordActorIfNeeded({
      actorId: request.actor,
      database,
      signingActor: { domain: signingDomain }
    })
  } catch (error) {
    logger.warn({
      message: 'Failed to record actor for like request',
      actorId: request.actor,
      err: toLoggableError(error)
    })
  }

  // A redelivered Like must not mint another notification or email. The
  // trade-off is deliberate: if the like row commits and the notification
  // write below then fails, the sender's retry finds the row and skips the
  // notification for good. A lost notification after a transient error is
  // preferred over a duplicate on every plain redelivery, which is the common
  // case.
  if (!inserted) return

  // Create like notification
  const status = await database.getStatus({ statusId })
  if (
    status &&
    (await shouldCreateNotification(database, status.actorId, request.actor))
  ) {
    const likeNotification = await createNotificationWithPolicy(database, {
      actorId: status.actorId,
      type: NotificationType.enum.like,
      sourceActorId: request.actor,
      statusId: status.id,
      groupKey: `like:${status.id}`
    })

    if (likeNotification && !likeNotification.filtered) {
      // Fire-and-forget: notification delivery must not fail the like action
      Promise.all([
        database.getActorFromId({ id: status.actorId }),
        database.getActorFromId({ id: request.actor })
      ])
        .then(async ([targetActor, sourceActor]) => {
          if (!sourceActor) return
          const editableStatus = getOriginalStatus(status)
          sendNotificationAlerts({
            database,
            actorId: status.actorId,
            sourceActorId: request.actor,
            sourceActor,
            statusId: status.id,
            events: [
              {
                type: NotificationType.enum.like,
                notificationId: likeNotification?.id,
                emailContent: isLocalAccountActor(targetActor)
                  ? {
                      recipientEmail: targetActor.account.email,
                      ...buildLikeEmail({
                        recipient: targetActor,
                        brand: await resolveActorEmailBrand(
                          database,
                          targetActor
                        ),
                        actor: sourceActor,
                        status: editableStatus
                      })
                    }
                  : undefined
              }
            ]
          })
        })
        .catch(() => undefined)
    }
  }
}
