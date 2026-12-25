import { z } from 'zod'

import { acceptFollowRequest } from '@/lib/actions/acceptFollowRequest'
import {
  acceptRelayRequest,
  rejectRelayRequest
} from '@/lib/actions/acceptRelayRequest'
import { applyRemoteBlock } from '@/lib/actions/applyRemoteBlock'
import { applyRemoteUnblock } from '@/lib/actions/applyRemoteUnblock'
import { createFollower } from '@/lib/actions/createFollower'
import { handleQuoteResponse } from '@/lib/actions/handleQuoteResponse'
import { rejectFollowRequest } from '@/lib/actions/rejectFollowRequest'
import { extractFollowIdCandidates } from '@/lib/actions/resolveFollowFromActivity'
import { undoFollowRequest } from '@/lib/actions/undoFollowRequest'
import { FollowRequest } from '@/lib/activities/followAction'
import { UndoFollow } from '@/lib/activities/undoFollow'
import { Database } from '@/lib/database/types'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { isFederationSigningActorIdUsername } from '@/lib/services/federation/instanceActor'
import {
  Accept,
  Block,
  Follow as FollowActivity,
  Reject
} from '@/lib/types/activitypub'
import type { Actor } from '@/lib/types/domain/actor'
import type { Follow } from '@/lib/types/domain/follow'
import {
  actorIdsMatch,
  extractActivityPubId,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { normalizeUsername } from '@/lib/utils/normalizeUsername'
import { isRecord } from '@/lib/utils/typeGuards'

// An Accept/Reject delivered to the instance/federation signing actor (or the
// shared inbox) may be a relay handshake response. Parse it leniently: relays
// echo the Follow we sent either as the full object or as a bare id string.
export const RelayHandshake = z
  .object({
    id: z.string(),
    actor: z.string(),
    type: z.enum(['Accept', 'Reject']),
    object: z.union([z.string(), z.object({ id: z.string() }).passthrough()])
  })
  .passthrough()

const LenientAcceptOrReject = z
  .object({
    id: z.string(),
    type: z.enum(['Accept', 'Reject']),
    actor: z.string()
  })
  .passthrough()

const BaseUndo = z
  .object({
    id: z.string(),
    actor: z.string(),
    type: z.literal('Undo')
  })
  .passthrough()

export type RelationshipActivityOutcome =
  | {
      kind: 'handled'
      data?: Record<string, unknown>
    }
  | {
      kind: 'ignored'
      rejectReason?: string
      logReason?: string
    }
  | {
      kind: 'not_found'
      rejectReason:
        'follow_creation_failed' | 'block_failed' | 'undo_block_not_found'
    }
  | {
      kind: 'forbidden'
      rejectReason: 'sender_actor_mismatch'
      verifiedSender: string
      activityActor: string
    }
  | {
      kind: 'unmatched'
    }

// The profile `id` names, when a personal inbox here would answer for it: the
// same rules as `OnlyLocalUserGuard`, which knows the host from the URL.
const getHostedActor = async (
  database: Database,
  id: string | null
): Promise<Actor | null> => {
  if (!id) return null
  const normalizedId = normalizeActorId(id)
  const actor =
    (await database.getActorFromId({ id })) ??
    (normalizedId && normalizedId !== id
      ? await database.getActorFromId({ id: normalizedId })
      : null)
  if (!actor?.privateKey || !isLocalAccountActor(actor)) return null
  if (isFederationSigningActorIdUsername(normalizeUsername(actor.username))) {
    return null
  }
  return (await isLocalDomain(database, actor.domain)) ? actor : null
}

const getReferencedFollow = async (
  database: Database,
  reference: unknown,
  belongs: (follow: Follow) => boolean
): Promise<Follow | null> => {
  const uri = extractActivityPubId(reference)
  if (!uri) return null
  for (const followId of extractFollowIdCandidates(uri)) {
    const follow = await database.getFollowFromId({ followId })
    if (follow && belongs(follow)) return follow
  }
  return null
}

// The author here whose quote an Accept or Reject answers.
const getQuotingActorId = async (
  database: Database,
  activity: Record<string, unknown>
): Promise<string | null> => {
  if (activity.type !== 'Accept' && activity.type !== 'Reject') return null
  const quoteRequestId = extractActivityPubId(activity.object)
  const edge = quoteRequestId
    ? await database.getStatusQuoteByQuoteRequestId({ quoteRequestId })
    : null
  if (!edge) return null
  const status = await database.getStatus({
    statusId: edge.statusId,
    withReplies: false
  })
  return status?.actorId ?? null
}

const parseUndoFollowData = (
  undoObject: unknown,
  activityActor: string,
  fallbackTargetActorId: string
) => {
  const undoFollow = FollowActivity.safeParse(undoObject)
  if (undoFollow.success) return undoFollow.data

  if (
    isRecord(undoObject) &&
    typeof undoObject.id === 'string' &&
    (!('type' in undoObject) || undoObject.type === 'Follow')
  ) {
    return {
      id: undoObject.id,
      actor:
        typeof undoObject.actor === 'string' ? undoObject.actor : activityActor,
      object:
        typeof undoObject.object === 'string'
          ? undoObject.object
          : fallbackTargetActorId,
      type: 'Follow' as const
    }
  }

  return null
}

export const handleRelayHandshake = async ({
  database,
  activity
}: {
  database: Database
  activity: unknown
}) => {
  const parsed = RelayHandshake.safeParse(activity)
  if (!parsed.success) return null
  const handshake = parsed.data
  return handshake.type === 'Accept'
    ? acceptRelayRequest({ activity: handshake, database })
    : rejectRelayRequest({ activity: handshake, database })
}

export interface HandleRelationshipActivityParams {
  database: Database
  activity: unknown
  verifiedSenderActorId: string
  localActor: Actor
}

export const handleRelationshipActivity = async ({
  database,
  activity,
  verifiedSenderActorId,
  localActor
}: HandleRelationshipActivityParams): Promise<RelationshipActivityOutcome> => {
  if (!isRecord(activity) || typeof activity.type !== 'string') {
    return { kind: 'unmatched' }
  }

  switch (activity.type) {
    case 'Accept':
    case 'Reject': {
      if (!LenientAcceptOrReject.safeParse(activity).success) {
        return { kind: 'unmatched' }
      }
      if (
        await handleQuoteResponse({
          database,
          activity,
          verifiedSenderActorId,
          signingDomain: localActor.domain
        })
      ) {
        return { kind: 'handled' }
      }

      const params = { database, recipientActorId: localActor.id }
      const accept = Accept.safeParse(activity)
      const reject = Reject.safeParse(activity)
      if (!accept.success && !reject.success) {
        return {
          kind: 'ignored',
          logReason: `${activity.type} of an object that is neither a Follow nor a known QuoteRequest`
        }
      }
      const follow = accept.success
        ? await acceptFollowRequest({ ...params, activity: accept.data })
        : reject.success
          ? await rejectFollowRequest({ ...params, activity: reject.data })
          : null
      return follow
        ? { kind: 'handled' }
        : { kind: 'ignored', rejectReason: 'follow_request_not_found' }
    }

    case 'Follow': {
      const parsed = FollowActivity.safeParse(activity)
      if (!parsed.success) return { kind: 'unmatched' }

      const follow = await createFollower({
        followRequest: parsed.data as FollowRequest,
        recipientActorId: localActor.id,
        database
      })
      if (!follow) {
        return { kind: 'not_found', rejectReason: 'follow_creation_failed' }
      }
      return { kind: 'handled', data: { target: follow.object } }
    }

    case 'Block': {
      const parsed = Block.safeParse(activity)
      if (!parsed.success) return { kind: 'unmatched' }

      const block = await applyRemoteBlock({
        database,
        activity: parsed.data,
        targetActorId: localActor.id,
        signingDomain: localActor.domain
      })
      if (!block) {
        return { kind: 'not_found', rejectReason: 'block_failed' }
      }
      return { kind: 'handled' }
    }

    case 'Undo': {
      const parsedUndo = BaseUndo.safeParse(activity)
      if (!parsedUndo.success) return { kind: 'unmatched' }

      const undoActivity = parsedUndo.data
      const undoObject = undoActivity.object

      if (typeof undoObject === 'string') {
        const block = await applyRemoteUnblock({
          database,
          actorId: undoActivity.actor,
          object: undoObject,
          targetActorId: localActor.id
        })
        if (block) {
          return { kind: 'handled' }
        }

        const undoneFollow = await undoFollowRequest({
          database,
          request: {
            id: undoActivity.id,
            actor: undoActivity.actor,
            type: 'Undo',
            object: {
              id: undoObject,
              actor: undoActivity.actor,
              object: localActor.id,
              type: 'Follow'
            }
          } as UndoFollow
        })
        if (undoneFollow) {
          return { kind: 'handled', data: { target: localActor.id } }
        }

        return { kind: 'ignored', logReason: 'reference-only Undo object' }
      }

      const followData = parseUndoFollowData(
        undoObject,
        undoActivity.actor,
        localActor.id
      )
      if (followData) {
        if (!actorIdsMatch(undoActivity.actor, followData.actor)) {
          return {
            kind: 'forbidden',
            rejectReason: 'sender_actor_mismatch',
            verifiedSender: undoActivity.actor,
            activityActor: followData.actor
          }
        }

        const result = await undoFollowRequest({
          database,
          request: {
            ...undoActivity,
            object: followData
          } as UndoFollow
        })
        if (!result) {
          return { kind: 'ignored', rejectReason: 'undo_follow_not_found' }
        }
        return { kind: 'handled', data: { target: followData.object } }
      }

      const undoBlock = Block.safeParse(undoObject)
      if (undoBlock.success) {
        if (!actorIdsMatch(undoActivity.actor, undoBlock.data.actor)) {
          return {
            kind: 'forbidden',
            rejectReason: 'sender_actor_mismatch',
            verifiedSender: undoActivity.actor,
            activityActor: undoBlock.data.actor
          }
        }

        const result = await applyRemoteUnblock({
          database,
          actorId: undoActivity.actor,
          object: undoBlock.data,
          targetActorId: localActor.id
        })
        if (!result) {
          return { kind: 'not_found', rejectReason: 'undo_block_not_found' }
        }
        return { kind: 'handled' }
      }

      return { kind: 'unmatched' }
    }

    default:
      return { kind: 'unmatched' }
  }
}

// The id of the profile here that an activity at the shared inbox is about,
// which the URL names at a personal inbox. An activity that only names an id
// finds it through the follow or block it belongs to.
const getAddressedActorId = async (
  database: Database,
  activity: Record<string, unknown>,
  activityActor: string
): Promise<string | null> => {
  switch (activity.type) {
    case 'Follow':
    case 'Block':
      return extractActivityPubId(activity.object) ?? null
    case 'Accept':
    case 'Reject': {
      const object = activity.object
      if (isRecord(object) && typeof object.actor === 'string') {
        return object.actor
      }
      const follow = await getReferencedFollow(database, object, (item) =>
        actorIdsMatch(item.targetActorId, activityActor)
      )
      return follow?.actorId ?? null
    }
    case 'Undo': {
      const object = activity.object
      if (isRecord(object) && object.object) {
        return extractActivityPubId(object.object) ?? null
      }
      const uri = extractActivityPubId(object)
      const block = uri ? await database.getBlockByUri({ uri }) : null
      if (block && actorIdsMatch(block.actorId, activityActor)) {
        return block.targetActorId
      }
      const follow = await getReferencedFollow(database, object, (item) =>
        actorIdsMatch(item.actorId, activityActor)
      )
      return follow?.targetActorId ?? null
    }
    default:
      return null
  }
}

const isRelationshipActivity = (activity: Record<string, unknown>) => {
  if (activity.type !== 'Undo') {
    return ['Accept', 'Reject', 'Follow', 'Block'].includes(
      String(activity.type)
    )
  }
  const { object } = activity
  return (
    typeof object === 'string' ||
    (isRecord(object) &&
      (object.type === undefined ||
        object.type === 'Follow' ||
        object.type === 'Block'))
  )
}

// The shared inbox's side of `handleRelationshipActivity`: finds the profile
// the activity is about, on any domain this server hosts, then applies the same
// handling. One that is about nobody here changes nothing.
export const handleSharedInboxRelationshipActivity = async ({
  database,
  activity,
  verifiedSenderActorId
}: {
  database: Database
  activity: Record<string, unknown>
  verifiedSenderActorId: string
}): Promise<RelationshipActivityOutcome> => {
  if (!isRelationshipActivity(activity)) return { kind: 'unmatched' }

  const activityActor = typeof activity.actor === 'string' ? activity.actor : ''
  if (!actorIdsMatch(activityActor, verifiedSenderActorId)) {
    return {
      kind: 'forbidden',
      rejectReason: 'sender_actor_mismatch',
      verifiedSender: verifiedSenderActorId,
      activityActor
    }
  }

  const quotingActorId = await getQuotingActorId(database, activity)
  if (!quotingActorId && (await handleRelayHandshake({ database, activity }))) {
    return { kind: 'handled' }
  }

  const localActor = await getHostedActor(
    database,
    quotingActorId ??
      (await getAddressedActorId(database, activity, activityActor))
  )
  if (!localActor) {
    return { kind: 'ignored', rejectReason: 'local_actor_not_found' }
  }
  if (localActor.suspendedAt) {
    return { kind: 'ignored', rejectReason: 'local_actor_suspended' }
  }
  return handleRelationshipActivity({
    database,
    activity,
    verifiedSenderActorId,
    localActor
  })
}
