import { recordActorIfNeeded } from '@/lib/actions/utils'
import { acceptFollow, rejectFollow } from '@/lib/activities'
import { FollowRequest } from '@/lib/activities/followAction'
import { Database } from '@/lib/database/types'
import {
  isActorApprovalPending,
  isActorConfirmationPending
} from '@/lib/services/guards/accountState'
import { notifyLocalFollow } from '@/lib/services/notifications/notifyLocalFollow'
import { FollowStatus } from '@/lib/types/domain/follow'
import { actorIdsMatch } from '@/lib/utils/activitypub'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { BLUESKY_BRIDGE_ACTOR_ID } from '@/lib/utils/blueskySharing'
import { getHashFromString } from '@/lib/utils/getHashFromString'

// The same Follow can arrive at the personal and the shared inbox at the same
// time. An id made from the activity makes the second insert find the first,
// instead of a second row and a second notification.
const getInboundFollowId = (
  activityId: string,
  actorId: string,
  targetActorId: string
) => {
  const hex = getHashFromString(
    `inbound-follow:${activityId}\0${actorId}\0${targetActorId}`
  )
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32)
  ].join('-')
}

interface CreateFollowerParams {
  followRequest: FollowRequest
  recipientActorId?: string
  database: Database
}
export const createFollower = async ({
  followRequest,
  recipientActorId,
  database
}: CreateFollowerParams) => {
  let targetActor = await database.getActorFromId({
    id: followRequest.object
  })
  if (!targetActor && followRequest.object.endsWith('/')) {
    targetActor = await database.getActorFromId({
      id: followRequest.object.replace(/\/+$/, '')
    })
  }
  if (!targetActor) return null

  if (recipientActorId && !actorIdsMatch(targetActor.id, recipientActorId)) {
    return null
  }

  if (!targetActor.privateKey) {
    return null
  }

  const followerActor = await recordActorIfNeeded({
    actorId: followRequest.actor,
    database,
    signingActor: targetActor
  })
  if (!followerActor) {
    return null
  }

  // Mastodon: a moved account takes no new followers (reject_follow_request!).
  if (
    targetActor.movedTo ||
    (await database.isEitherBlocking({
      actorIdA: followerActor.id,
      actorIdB: targetActor.id
    }))
  ) {
    await rejectFollow(targetActor, followerActor.inboxUrl, followRequest)
    return followRequest
  }

  // Nobody has shown yet that this account is theirs (unconfirmed), or it may
  // not act yet (not approved: on a paid domain, not paid). It must not sign an
  // Accept, so the follow waits as a request, whatever the settings say. The
  // request is a notification with Approve and Reject once its owner is in.
  const mayNotActYet =
    isActorConfirmationPending(targetActor) ||
    isActorApprovalPending(targetActor)

  // Check if target actor requires manual approval for followers
  const settings = await database.getActorSettings({
    actorId: targetActor.id
  })
  const manuallyApprovesFollowers = settings?.manuallyApprovesFollowers ?? true
  const bridgeSharingEnabled =
    !mayNotActYet &&
    followerActor.id === BLUESKY_BRIDGE_ACTOR_ID &&
    Boolean(
      await database.getAcceptedOrRequestedFollow({
        actorId: targetActor.id,
        targetActorId: followerActor.id
      })
    )

  const existingFollow =
    (await database.getAcceptedOrRequestedFollow({
      actorId: followerActor.id,
      targetActorId: targetActor.id
    })) ??
    (await database.getAcceptedOrRequestedFollow({
      actorId: followerActor.id.replace(/\/+$/, ''),
      targetActorId: targetActor.id.replace(/\/+$/, '')
    }))

  // Mastodon: a silenced account only ever asks to follow (FollowService).
  const mustApprove =
    mayNotActYet ||
    Boolean(followerActor.silencedAt) ||
    (manuallyApprovesFollowers && !bridgeSharingEnabled)

  if (existingFollow) {
    // A member of this server: `followActor` stored the row before it sent this
    // Follow, which is named after it, so nobody has answered it yet. A row of
    // anybody else is one this handler made, and the Follow a retry.
    const isUnanswered =
      existingFollow.status === FollowStatus.enum.Requested &&
      isLocalAccountActor(followerActor) &&
      followRequest.id ===
        `https://${followerActor.domain}/${existingFollow.id}`

    if (isUnanswered && mustApprove) {
      const notified = await database.getNotificationFromFollowId({
        followId: existingFollow.id
      })
      if (!notified) {
        await notifyLocalFollow({
          database,
          targetActor,
          followerActor,
          followId: existingFollow.id,
          type: 'follow_request'
        })
      }
      return followRequest
    }
    if (
      isUnanswered ||
      (bridgeSharingEnabled &&
        existingFollow.status === FollowStatus.enum.Requested)
    ) {
      await database.updateFollowStatus({
        followId: existingFollow.id,
        status: FollowStatus.enum.Accepted
      })
      await notifyLocalFollow({
        database,
        targetActor,
        followerActor,
        followId: existingFollow.id,
        type: 'follow'
      })
    }
    if (
      bridgeSharingEnabled ||
      isUnanswered ||
      (existingFollow.status === FollowStatus.enum.Accepted && !mayNotActYet)
    ) {
      await acceptFollow(targetActor, followerActor.inboxUrl, followRequest)
    }
    return followRequest
  }

  const inboundFollowId = getInboundFollowId(
    followRequest.id,
    followerActor.id,
    targetActor.id
  )
  const sameActivity = await database.getFollowFromId({
    followId: inboundFollowId
  })
  if (
    sameActivity?.status === FollowStatus.enum.Requested ||
    sameActivity?.status === FollowStatus.enum.Accepted
  ) {
    // The delivery to the other inbox got here first, since the check above.
    return followRequest
  }
  // A server may use the id again after an Undo or a Reject.
  const followId = sameActivity ? undefined : inboundFollowId

  if (mustApprove) {
    // Create follow with Requested status, don't auto-accept
    const { follow, inserted } = await database.createFollowIfAbsent({
      id: followId,
      actorId: followerActor.id,
      targetActorId: targetActor.id,
      status: FollowStatus.enum.Requested,
      inbox: followerActor.inboxUrl,
      sharedInbox: followerActor.sharedInboxUrl
    })

    if (inserted) {
      await notifyLocalFollow({
        database,
        targetActor,
        followerActor,
        followId: follow.id,
        type: 'follow_request'
      })
    }
  } else {
    // Auto-accept: create follow with Accepted status and send Accept activity
    const { follow, inserted } = await database.createFollowIfAbsent({
      id: followId,
      actorId: followerActor.id,
      targetActorId: targetActor.id,
      status: FollowStatus.enum.Accepted,
      inbox: followerActor.inboxUrl,
      sharedInbox: followerActor.sharedInboxUrl
    })

    if (inserted) {
      await Promise.all([
        acceptFollow(targetActor, followerActor.inboxUrl, followRequest),
        notifyLocalFollow({
          database,
          targetActor,
          followerActor,
          followId: follow.id,
          type: 'follow'
        })
      ])
    }
  }

  return followRequest
}
