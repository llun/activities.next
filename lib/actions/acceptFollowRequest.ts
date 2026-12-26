import { resolveFollowFromActivity } from '@/lib/actions/resolveFollowFromActivity'
import { AcceptFollow } from '@/lib/activities/acceptFollow'
import { Database } from '@/lib/database/types'
import {
  FOLLOW_TIMELINE_BACKFILL_JOB_NAME,
  SEND_UNDO_FOLLOW_JOB_NAME
} from '@/lib/jobs/names'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildFollowEmail } from '@/lib/services/email/templates/follow'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import { NotificationType } from '@/lib/types/database/operations'
import { FollowStatus } from '@/lib/types/domain/follow'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

interface AcceptFollowRequestParams {
  activity: AcceptFollow
  database: Database
  recipientActorId?: string
  // Authorize without the target's follow email/push (Mastodon's silent
  // authorize!, used when a move rewrites a pending request).
  silent?: boolean
}

export const acceptFollowRequest = async ({
  activity,
  database,
  recipientActorId,
  silent = false
}: AcceptFollowRequestParams) => {
  const follow = await resolveFollowFromActivity({
    activity,
    database,
    recipientActorId
  })
  if (!follow) return null
  // A row is kept after an unfollow or a refusal, and its id stays known to the
  // other side, whose Accept must not bring the follow back.
  if (
    follow.status !== FollowStatus.enum.Requested &&
    follow.status !== FollowStatus.enum.Accepted
  ) {
    return null
  }

  if (
    await database.isEitherBlocking({
      actorIdA: follow.actorId,
      actorIdB: follow.targetActorId
    })
  ) {
    await database.updateFollowStatus({
      followId: follow.id,
      status: FollowStatus.enum.Undo
    })

    getQueue()
      .publish({
        id: getHashFromString(`${follow.id}/undo`),
        name: SEND_UNDO_FOLLOW_JOB_NAME,
        data: {
          actorId: follow.actorId,
          follow
        }
      })
      .catch((error) => {
        logger.warn({
          err: toLoggableError(error),
          message: 'Failed to queue Undo Follow federation',
          actorId: follow.actorId,
          targetActorId: follow.targetActorId,
          followId: follow.id
        })
      })

    return {
      ...follow,
      status: FollowStatus.enum.Undo
    }
  }

  const wasAlreadyAccepted = follow.status === FollowStatus.enum.Accepted
  await database.updateFollowStatus({
    followId: follow.id,
    status: FollowStatus.enum.Accepted
  })

  const [actor, targetActor] = await Promise.all([
    database.getActorFromId({ id: follow.actorId }),
    database.getActorFromId({ id: follow.targetActorId })
  ])

  if (
    !silent &&
    !wasAlreadyAccepted &&
    actor &&
    isLocalAccountActor(targetActor)
  ) {
    sendNotificationAlerts({
      database,
      actorId: targetActor.id,
      sourceActorId: actor.id,
      sourceActor: actor,
      events: [
        {
          type: NotificationType.enum.follow,
          emailContent: {
            recipientEmail: targetActor.account.email,
            ...buildFollowEmail({
              recipient: targetActor,
              actor,
              brand: await resolveActorEmailBrand(database, targetActor)
            })
          }
        }
      ]
    })
  }

  // Populate the new follower's home timeline: first discovery of a remote
  // actor backfills their recent outbox; an actor we already have statuses
  // for gets those merged in. The job re-checks every gate; this only
  // requires what is knowable here — a local follower. Published after
  // updateFollowStatus committed Accepted so the job sees the follow.
  // Dedup id is per follow row (#backfill suffix keeps it clear of every
  // other job's id space; an Accept redelivery dedups, and the job is
  // safe against repeated execution anyway).
  if (isLocalAccountActor(actor)) {
    getQueue()
      .publish({
        id: getHashFromString(`${follow.id}#backfill`),
        name: FOLLOW_TIMELINE_BACKFILL_JOB_NAME,
        data: { actorId: follow.actorId, targetActorId: follow.targetActorId }
      })
      .catch((error) => {
        logger.warn({
          err: toLoggableError(error),
          message: 'Failed to queue follow timeline backfill',
          actorId: follow.actorId,
          targetActorId: follow.targetActorId
        })
      })
  }

  return {
    ...follow,
    status: FollowStatus.enum.Accepted
  }
}
