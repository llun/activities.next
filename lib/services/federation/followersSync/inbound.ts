import { trace } from '@opentelemetry/api'
import { after } from 'next/server'

import type { Database } from '@/lib/database/types'
import { SYNCHRONIZE_FOLLOWERS_JOB_NAME } from '@/lib/jobs/names'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getQueue } from '@/lib/services/queue'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { getTrustedFollowersUrl } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  computeFollowersDigest,
  getHttpOrigin,
  getUrlPrefix,
  isSameHttpOrigin
} from './digest'
import {
  COLLECTION_SYNCHRONIZATION_HEADER,
  parseCollectionSynchronization
} from './header'
import { getLocalFollowersOnHost } from './partialCollection'
import { ExpiringKeys } from './throttle'

// At most one synchronization per sender, and per sender host, in this
// window. The queue id carries the window (a burst of deliveries queues one
// job) and the in-process claims below cover queues that do not dedupe ids
// (NoQueue runs every publish inline). A claim is taken synchronously before
// the publish, so concurrent deliveries cannot all pass it.
export const FOLLOWERS_SYNC_WINDOW_MS = 15 * 60 * 1000
// How long "our digest equals this header" is remembered, so a burst of
// deliveries carrying the same header runs no query.
export const FOLLOWERS_SYNC_MATCH_CACHE_MS = 5 * 60 * 1000
const MAX_CACHED_KEYS = 2000
const claims = new ExpiringKeys(MAX_CACHED_KEYS)
const matchingDigests = new ExpiringKeys(MAX_CACHED_KEYS)

const senderKey = (senderId: string) => `sender:${senderId}`
const hostKey = (origin: string) => `host:${origin}`
const matchKey = (senderId: string, digest: string) =>
  JSON.stringify([senderId, digest])

const isClaimed = (senderId: string, origin: string, now: number) =>
  claims.has(senderKey(senderId), now) || claims.has(hostKey(origin), now)

export const resetFollowersSyncThrottle = () => {
  claims.clear()
  matchingDigests.clear()
}

export const getFollowersSyncJobId = (senderId: string, now: number) =>
  getHashFromString(
    JSON.stringify([
      SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      senderId,
      Math.floor(now / FOLLOWERS_SYNC_WINDOW_MS)
    ])
  )

export type FollowersSyncDecision =
  | 'invalid_header'
  | 'local_or_bluesky_sender'
  | 'unknown_sender'
  | 'collection_mismatch'
  | 'url_off_origin'
  | 'backed_off'
  | 'no_signing_actor'
  | 'other_served_domain'
  | 'digest_matches'
  | 'throttled'
  | 'queued'

const record = (decision: FollowersSyncDecision, senderId: string) => {
  trace.getActiveSpan()?.addEvent('followers_sync_header', {
    'followers_sync.decision': decision,
    'followers_sync.sender': senderId
  })
  return decision
}

/**
 * The receiving half of FEP-8fcf: decide whether a `Collection-Synchronization`
 * header from a verified sender is worth a synchronization, and queue it. It
 * never changes a follow itself — only the job does, after a signed fetch of
 * the sender's partial collection whose digest matches this header.
 *
 * Every gate must pass: a remote, non-Bluesky sender we know; `collectionId`
 * equal to its stored followers URL; `url` on its scheme and host; the request received
 * on the federation signer's domain (the partial collection lists only the
 * signer's host, so follows by actors on another served domain cannot be
 * judged); and a digest that differs from ours.
 */
export const maybeQueueFollowersSync = async ({
  database,
  verifiedSenderActorId,
  header,
  requestOrigin,
  now = Date.now()
}: {
  database: Database
  verifiedSenderActorId: string
  header: string
  requestOrigin: string
  now?: number
}): Promise<FollowersSyncDecision> => {
  const params = parseCollectionSynchronization(header)
  if (!params) {
    logger.info({
      message: 'Ignored a malformed Collection-Synchronization header',
      senderActorId: verifiedSenderActorId
    })
    return record('invalid_header', verifiedSenderActorId)
  }

  const senderOrigin = getHttpOrigin(verifiedSenderActorId)
  if (!senderOrigin || isBlueskyId(verifiedSenderActorId)) {
    return record('local_or_bluesky_sender', verifiedSenderActorId)
  }
  // The cheap, in-memory answers first: no query for a header we just
  // compared, or for a sender (or host) already synchronized in this window.
  if (
    matchingDigests.has(matchKey(verifiedSenderActorId, params.digest), now)
  ) {
    return record('digest_matches', verifiedSenderActorId)
  }
  if (isClaimed(verifiedSenderActorId, senderOrigin, now)) {
    return record('throttled', verifiedSenderActorId)
  }

  if (await isLocalDomain(database, verifiedSenderActorId)) {
    return record('local_or_bluesky_sender', verifiedSenderActorId)
  }

  const sender = await database.getActorFromId({ id: verifiedSenderActorId })
  if (!sender) return record('unknown_sender', verifiedSenderActorId)

  const followersUrl = getTrustedFollowersUrl(sender.id, sender.followersUrl)
  if (!followersUrl || followersUrl !== params.collectionId) {
    return record('collection_mismatch', sender.id)
  }
  if (!isSameHttpOrigin(params.url, sender.id)) {
    return record('url_off_origin', sender.id)
  }
  const backoff = sender.followersSyncBackoff
  if (backoff && backoff.digest === params.digest && backoff.until > now) {
    return record('backed_off', sender.id)
  }

  const signingActor = await getFederationSigningActor(database)
  const signerPrefix = signingActor ? getUrlPrefix(signingActor.id) : null
  if (!signerPrefix) return record('no_signing_actor', sender.id)
  if (getUrlPrefix(requestOrigin) !== signerPrefix) {
    return record('other_served_domain', sender.id)
  }

  const ourDigest = computeFollowersDigest(
    await getLocalFollowersOnHost({
      database,
      actorId: sender.id,
      prefix: signerPrefix
    })
  )
  if (ourDigest === params.digest) {
    // Keyed by the verified id, as the early read above looks it up.
    matchingDigests.set(
      matchKey(verifiedSenderActorId, params.digest),
      now + FOLLOWERS_SYNC_MATCH_CACHE_MS
    )
    return record('digest_matches', sender.id)
  }

  // Check and claim with no await in between: of concurrent deliveries only
  // the first gets here. Every in-process key uses the verified id, the one
  // the early checks above read.
  if (isClaimed(verifiedSenderActorId, senderOrigin, now)) {
    return record('throttled', sender.id)
  }
  const until = now + FOLLOWERS_SYNC_WINDOW_MS
  claims.set(senderKey(verifiedSenderActorId), until)
  claims.set(hostKey(senderOrigin), until)
  try {
    await getQueue().publish({
      id: getFollowersSyncJobId(sender.id, now),
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: { actorId: sender.id, url: params.url, digest: params.digest }
    })
  } catch (error) {
    claims.delete(senderKey(verifiedSenderActorId))
    claims.delete(hostKey(senderOrigin))
    throw error
  }
  return record('queued', sender.id)
}

/**
 * Called by both inboxes once the signature guard passed. The header is
 * handled after the response is sent, and every error is contained here, so
 * the header can neither fail nor slow down an inbox delivery.
 */
export const scheduleFollowersSync = (
  request: Request,
  {
    database,
    verifiedSenderActorId
  }: { database: Database; verifiedSenderActorId: string }
) => {
  const header = request.headers.get(COLLECTION_SYNCHRONIZATION_HEADER)
  if (!header) return

  let requestOrigin: string
  try {
    // The served domain the request arrived on, as the signature guard reads it.
    requestOrigin = new URL(`https://${headerHost(request.headers)}`).origin
  } catch (error) {
    logger.error({
      err: toLoggableError(error),
      message:
        'Failed to read the host of a Collection-Synchronization request',
      senderActorId: verifiedSenderActorId
    })
    return
  }

  const run = async () => {
    try {
      await maybeQueueFollowersSync({
        database,
        verifiedSenderActorId,
        header,
        requestOrigin
      })
    } catch (error) {
      logger.error({
        err: toLoggableError(error),
        message: 'Failed to handle a Collection-Synchronization header',
        senderActorId: verifiedSenderActorId
      })
    }
  }

  try {
    after(run)
  } catch {
    // Outside a request scope (`after` throws there): run it detached; `run`
    // never rejects.
    void run()
  }
}
