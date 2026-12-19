import { trace } from '@opentelemetry/api'

import { acceptFollowRequest } from '@/lib/actions/acceptFollowRequest'
import { undoFollow } from '@/lib/actions/unfollowActor'
import { isActivityPubDocumentResponse } from '@/lib/activities/activityPubResponse'
import { toCollectionItems } from '@/lib/activities/orderedCollection'
import { signedActivityPubRequest } from '@/lib/activities/signedRequest'
import type { UndoFollow } from '@/lib/activities/undoFollow'
import type { Database } from '@/lib/database/types'
import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getDeliveryJobId } from '@/lib/services/federation/enqueueDeliveries'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import { type Follow, FollowStatus } from '@/lib/types/domain/follow'
import {
  normalizeActivityPubUri,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { ACTIVITY_STREAM_URL } from '@/lib/utils/activitystream'
import { isBlueskyId, isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { toLoggableUrl } from '@/lib/utils/loggableUrl'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  computeFollowersDigest,
  getUrlPrefix,
  isIdUnderPrefix,
  isSameHttpOrigin
} from './digest'
import { getLocalFollowersOnHost } from './partialCollection'

// A partial collection is one page of the follows from one host; past this a
// list is refused rather than read in part.
export const MAX_FOLLOWERS_SYNC_ITEMS = 50_000
// After a run that left our digest different from the header's, the same
// digest is not synchronized again for this long.
export const FOLLOWERS_SYNC_BACKOFF_MS = 6 * 60 * 60 * 1000
// The digest of an empty list: 64 zeros.
const EMPTY_FOLLOWERS_DIGEST = computeFollowersDigest([])

export type FollowersSyncResult =
  | 'sender_not_eligible'
  | 'url_off_origin'
  | 'not_federated'
  | 'no_signing_actor'
  | 'fetch_failed'
  | 'fetch_refused'
  | 'invalid_collection'
  | 'paged_collection'
  | 'too_many_items'
  | 'digest_mismatch'
  | 'empty_list_kept_followers'
  | 'synchronized'

export type FollowersSyncChanges = {
  undone: number
  accepted: number
  undoQueued: number
}

const COLLECTION_TYPES = new Set(['OrderedCollection', 'Collection'])

const hasCollectionType = (type: unknown) =>
  typeof type === 'string'
    ? COLLECTION_TYPES.has(type)
    : Array.isArray(type) &&
      type.some(
        (item) => typeof item === 'string' && COLLECTION_TYPES.has(item)
      )

// Membership is compared leniently (case, a trailing slash): a listed id that
// differs from ours only in spelling must keep our follow, never remove it.
const membershipKey = (id: string) => (normalizeActorId(id) ?? id).toLowerCase()

type FetchedList =
  | { ok: true; ids: Set<string> }
  | {
      ok: false
      reason: Extract<
        FollowersSyncResult,
        | 'fetch_failed'
        | 'fetch_refused'
        | 'invalid_collection'
        | 'paged_collection'
        | 'too_many_items'
      >
    }

// Signed GET of the partial collection. Its answer is trusted because of the
// host it came from, so no cross-host redirect is followed, the body must be
// labelled ActivityPub, and its `id` must be the URL we asked for.
const fetchPartialCollection = async ({
  url,
  signingActor,
  prefix
}: {
  url: string
  signingActor: Actor
  prefix: string
}): Promise<FetchedList> => {
  let response
  try {
    response = await signedActivityPubRequest({
      actor: signingActor,
      method: 'GET',
      url,
      requestOptions: { allowCrossHostRedirects: false }
    })
  } catch (error) {
    logger.warn({
      err: toLoggableError(error),
      message: 'Failed to fetch a followers synchronization collection',
      url: toLoggableUrl(url)
    })
    return { ok: false, reason: 'fetch_failed' }
  }
  // A 429 or a 5xx may pass; any other answer that is not an ActivityPub
  // document (a lasting 4xx, an HTML page) will be the same answer next time.
  if (response.statusCode === 429 || response.statusCode >= 500) {
    return { ok: false, reason: 'fetch_failed' }
  }
  if (!isActivityPubDocumentResponse(response, url)) {
    return { ok: false, reason: 'fetch_refused' }
  }

  let document: unknown
  try {
    document = JSON.parse(response.body)
  } catch {
    return { ok: false, reason: 'invalid_collection' }
  }
  if (
    !isRecord(document) ||
    !hasCollectionType(document.type) ||
    typeof document.id !== 'string' ||
    normalizeActivityPubUri(document.id) !== normalizeActivityPubUri(url)
  ) {
    return { ok: false, reason: 'invalid_collection' }
  }

  // A collection that pages its items (`first`, `next`), even alongside some
  // inline ones, would be read in part; one with no item list at all says
  // nothing about who follows.
  if (document.first !== undefined || document.next !== undefined) {
    return { ok: false, reason: 'paged_collection' }
  }
  const rawItems = document.orderedItems ?? document.items
  if (rawItems === undefined || rawItems === null) {
    return { ok: false, reason: 'invalid_collection' }
  }
  const items = toCollectionItems<unknown>(rawItems)
  if (items.length > MAX_FOLLOWERS_SYNC_ITEMS) {
    return { ok: false, reason: 'too_many_items' }
  }

  const ids = new Set<string>()
  for (const item of items) {
    const id =
      typeof item === 'string'
        ? item
        : isRecord(item) && typeof item.id === 'string'
          ? item.id
          : null
    if (id && isIdUnderPrefix(id, prefix)) ids.add(id)
  }
  return { ok: true, ids }
}

const queueUndoForUnknownFollow = async ({
  follower,
  sender,
  parentMessageId
}: {
  follower: Actor
  sender: Actor
  parentMessageId: string
}) => {
  // Only to the sender's own server: a stored inbox elsewhere would let a
  // remote list aim our Undo deliveries at a third party. A shared inbox on
  // another origin falls back to the sender's own inbox (Mastodon's target).
  const inbox = [sender.sharedInboxUrl, sender.inboxUrl].find(
    (candidate) => candidate && isSameHttpOrigin(candidate, sender.id)
  )
  if (!inbox) return false
  // We have no id for a follow we never stored; receivers (Mastodon among
  // them) match the Undo on its actor and object.
  const followKey = getHashFromString(
    JSON.stringify(['followers-sync', follower.id, sender.id])
  )
  const activity: UndoFollow = {
    '@context': ACTIVITY_STREAM_URL,
    id: `${follower.id}#follows/${followKey}/undo`,
    type: 'Undo',
    actor: follower.id,
    object: {
      id: `${follower.id}#follows/${followKey}`,
      type: 'Follow',
      actor: follower.id,
      object: sender.id
    }
  }
  await getQueue().publish({
    id: getDeliveryJobId(`${parentMessageId}#undo:${follower.id}`, inbox),
    name: DELIVER_ACTIVITY_JOB_NAME,
    data: {
      inbox,
      actorId: follower.id,
      activity: activity as unknown as Record<string, unknown>
    }
  })
  return true
}

const getLocalFollower = async (database: Database, actorId: string) => {
  const actor = await database.getActorFromId({ id: actorId })
  return isLocalAccountActor(actor) && actor.privateKey ? actor : null
}

/**
 * The job half of FEP-8fcf. Fetches the sender's partial followers collection
 * signed by the federation signer and, only when the digest of what it lists
 * on the signer's host equals the digest the header carried, reconciles the
 * follows of the sender by local actors on that host:
 *
 * - an Accepted follow the list does not name is undone (`undoFollow`);
 * - a listed actor whose follow is still Requested is accepted;
 * - a listed actor with no follow gets an Undo Follow, since the sender
 *   believes we follow it.
 *
 * A failed or partial fetch, a document that is not the collection asked for,
 * or a digest mismatch changes nothing. Neither does a list naming none of
 * our accounts (or an all-zero header digest) while some of them follow the
 * sender: a list that would drop every real follower is treated as bad data,
 * never acted on. Re-running it changes nothing more.
 */
export const synchronizeFollowers = async ({
  database,
  actorId,
  url,
  digest,
  messageId
}: {
  database: Database
  actorId: string
  url: string
  digest: string
  messageId: string
}): Promise<{
  result: FollowersSyncResult
  changes?: FollowersSyncChanges
}> => {
  const span = trace.getActiveSpan()
  const finish = (
    result: FollowersSyncResult,
    changes?: FollowersSyncChanges
  ) => {
    span?.addEvent('followers_sync_result', {
      'followers_sync.result': result,
      'followers_sync.sender': actorId,
      ...(changes
        ? {
            'followers_sync.undone': changes.undone,
            'followers_sync.accepted': changes.accepted,
            'followers_sync.undo_queued': changes.undoQueued
          }
        : null)
    })
    return { result, changes }
  }

  if (isBlueskyId(actorId) || (await isLocalDomain(database, actorId))) {
    return finish('sender_not_eligible')
  }
  const sender = await database.getActorFromId({ id: actorId })
  if (!sender) return finish('sender_not_eligible')
  if (!isSameHttpOrigin(url, sender.id)) return finish('url_off_origin')
  // An undecidable policy throws: the queue retries and nothing changed.
  if (!(await canFederateWithDomain(database, sender.id))) {
    return finish('not_federated')
  }

  const signingActor = await getFederationSigningActor(database)
  const prefix = signingActor ? getUrlPrefix(signingActor.id) : null
  if (!signingActor || !prefix) return finish('no_signing_actor')

  const backOff = async () => {
    await database.setActorFollowersSyncBackoff({
      actorId: sender.id,
      digest,
      until: Date.now() + FOLLOWERS_SYNC_BACKOFF_MS
    })
  }

  const fetched = await fetchPartialCollection({ url, signingActor, prefix })
  if (!fetched.ok) {
    // A network failure, 429 or 5xx may pass; an answer we refuse will be the
    // same answer next time, so stop asking for this digest for a while.
    if (fetched.reason !== 'fetch_failed') await backOff()
    return finish(fetched.reason)
  }

  const acceptedFollows = (
    await database.getLocalFollowersForActorId({ targetActorId: sender.id })
  ).filter((follow) => isIdUnderPrefix(follow.actorId, prefix))

  // The hard invariant: an empty list never removes real followers.
  if (
    acceptedFollows.length > 0 &&
    (fetched.ids.size === 0 || digest === EMPTY_FOLLOWERS_DIGEST)
  ) {
    logger.warn({
      message:
        'Followers synchronization list names none of our followers while some follow the sender; no follow changed',
      senderActorId: sender.id,
      url: toLoggableUrl(url),
      listedCount: fetched.ids.size,
      emptyHeaderDigest: digest === EMPTY_FOLLOWERS_DIGEST,
      acceptedFollowCount: acceptedFollows.length
    })
    await backOff()
    return finish('empty_list_kept_followers')
  }

  // The safety rule: act only on the exact list the header described.
  if (computeFollowersDigest(fetched.ids) !== digest) {
    logger.warn({
      message:
        'Followers synchronization list does not match the header digest; no follow changed',
      senderActorId: sender.id,
      url: toLoggableUrl(url)
    })
    await backOff()
    return finish('digest_mismatch')
  }

  const changes: FollowersSyncChanges = {
    undone: 0,
    accepted: 0,
    undoQueued: 0
  }
  const listedKeys = new Set(Array.from(fetched.ids, membershipKey))

  // `follows` has no unique constraint, so one follower may have several
  // Accepted rows: group them, send one Undo, and mark every row Undo, or the
  // leftover row keeps the digests apart and the next run sends another Undo.
  const acceptedByFollower = new Map<string, Follow[]>()
  for (const follow of acceptedFollows) {
    const rows = acceptedByFollower.get(follow.actorId)
    if (rows) rows.push(follow)
    else acceptedByFollower.set(follow.actorId, [follow])
  }
  const acceptedKeys = new Set(
    Array.from(acceptedByFollower.keys(), membershipKey)
  )

  for (const [actorId, [first, ...duplicates]] of acceptedByFollower) {
    if (listedKeys.has(membershipKey(actorId))) continue
    const follower = await getLocalFollower(database, actorId)
    if (!follower) continue
    await undoFollow(database, follower, first)
    for (const duplicate of duplicates) {
      await database.updateFollowStatus({
        followId: duplicate.id,
        status: FollowStatus.enum.Undo
      })
    }
    changes.undone++
  }

  // Listed ids we do not see following: keep only our own account actors, in
  // one batched query, before looking any of them up.
  const unexpectedIds = Array.from(fetched.ids).filter(
    (id) => !acceptedKeys.has(membershipKey(id))
  )
  const localIds =
    unexpectedIds.length > 0
      ? await database.getLocalAccountActorIds({ ids: unexpectedIds })
      : []
  for (const id of localIds) {
    const follower = await getLocalFollower(database, id)
    if (!follower) continue

    const existing = await database.getAcceptedOrRequestedFollow({
      actorId: follower.id,
      targetActorId: sender.id
    })
    if (existing?.status === FollowStatus.enum.Accepted) continue
    if (existing?.status === FollowStatus.enum.Requested) {
      // The sender's Accept was lost: apply it the way an inbound Accept is.
      const accepted = await acceptFollowRequest({
        database,
        recipientActorId: follower.id,
        activity: {
          '@context': ACTIVITY_STREAM_URL,
          id: `${sender.id}#followers-sync/accept/${existing.id}`,
          type: 'Accept',
          actor: sender.id,
          object: {
            id: `https://${follower.domain}/${existing.id}`,
            type: 'Follow',
            actor: follower.id,
            object: sender.id
          }
        }
      })
      if (accepted?.status === FollowStatus.enum.Accepted) changes.accepted++
      continue
    }

    if (
      await queueUndoForUnknownFollow({
        follower,
        sender,
        parentMessageId: messageId
      })
    ) {
      changes.undoQueued++
    }
  }

  // Still out of step (an Undo the sender has yet to apply, a spelling we
  // keep): the same header would only repeat this run, so hold it back.
  const ourIds = await getLocalFollowersOnHost({
    database,
    actorId: sender.id,
    prefix
  })
  if (computeFollowersDigest(ourIds) !== digest) await backOff()

  return finish('synchronized', changes)
}
