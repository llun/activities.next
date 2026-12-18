import type { Database } from '@/lib/database/types'
import { isFederationSigningActorUsername } from '@/lib/services/federation/instanceActor'
import { getLocalActorFollowersId } from '@/lib/utils/activitypubId'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT,
  ACTIVITY_STREAM_PUBLIC_TERM
} from '@/lib/utils/activitystream'
import { isBlueskyId } from '@/lib/utils/blueskyId'

import { computeFollowersDigest, getUrlPrefix, isIdUnderPrefix } from './digest'
import { formatCollectionSynchronization } from './header'

export const FOLLOWERS_SYNCHRONIZATION_PATH = 'followers_synchronization'

// The partial-collection URL of a local actor, derived from its id the way
// the followers_synchronization route builds its `id`.
export const getFollowersSynchronizationUrl = (actorId: string) =>
  `${actorId}/${FOLLOWERS_SYNCHRONIZATION_PATH}`

const toRecipients = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string')
  }
  return []
}

// The three spellings of the public collection getVisibility accepts.
const PUBLIC_RECIPIENTS = new Set([
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT,
  ACTIVITY_STREAM_PUBLIC_TERM
])
const isAddressedToPublic = (activity: Record<string, unknown>) =>
  [...toRecipients(activity.to), ...toRecipients(activity.cc)].some(
    (recipient) => PUBLIC_RECIPIENTS.has(recipient)
  )

// Whether the activity is a followers-only one: addressed to the actor's own
// followers collection and not to Public in any spelling. Mastodon sends the
// header only then (`DistributionWorker` sets `synchronize_followers` for a
// `private_visibility?` status), never on public or unlisted deliveries.
export const isAddressedToFollowersOnly = (
  activity: Record<string, unknown>,
  followersUrl: string
) =>
  !isAddressedToPublic(activity) &&
  [...toRecipients(activity.to), ...toRecipients(activity.cc)].includes(
    followersUrl
  )

const isFederationSigningActorId = (actorId: string) => {
  try {
    const username = new URL(actorId).pathname.split('/').filter(Boolean).pop()
    return username ? isFederationSigningActorUsername(username) : false
  } catch {
    return true
  }
}

/**
 * The FEP-8fcf `Collection-Synchronization` header value for each inbox,
 * computed once per activity: one query reads the sender's accepted
 * followers, grouped here by `scheme://host`. An inbox gets a header only when
 * the activity is followers-only (addressed to the sender's stored followers
 * collection, not to Public) and at least one of those followers lives on the
 * inbox's host, so a relay or a mention-only inbox gets none. The caller
 * treats a throw as "no headers".
 */
export const getFollowersSynchronizationHeaders = async ({
  database,
  actorId,
  activity,
  inboxes
}: {
  database: Database
  actorId: string
  activity: Record<string, unknown>
  inboxes: readonly string[]
}): Promise<Map<string, string>> => {
  const headers = new Map<string, string>()
  if (inboxes.length === 0) return headers
  if (isBlueskyId(actorId) || isFederationSigningActorId(actorId)) {
    return headers
  }
  // Before any query: a public or unlisted activity never carries it.
  if (isAddressedToPublic(activity)) return headers
  // The stored followers collection (one settings read); the constructed one
  // for an actor whose row has none.
  const followersUrl =
    (await database.getActorSettings({ actorId }))?.followersUrl ||
    getLocalActorFollowersId(actorId)
  if (!isAddressedToFollowersOnly(activity, followersUrl)) return headers

  const followerIds = await database.getAcceptedFollowerIds({
    targetActorId: actorId
  })
  if (followerIds.length === 0) return headers

  const followersByPrefix = new Map<string, string[]>()
  for (const id of followerIds) {
    const prefix = getUrlPrefix(id)
    if (!prefix || !isIdUnderPrefix(id, prefix)) continue
    const group = followersByPrefix.get(prefix)
    if (group) group.push(id)
    else followersByPrefix.set(prefix, [id])
  }

  const headerByPrefix = new Map<string, string | null>()
  for (const inbox of inboxes) {
    const prefix = getUrlPrefix(inbox)
    if (!prefix) continue
    if (!headerByPrefix.has(prefix)) {
      const onHost = followersByPrefix.get(prefix)
      headerByPrefix.set(
        prefix,
        onHost
          ? formatCollectionSynchronization({
              collectionId: followersUrl,
              url: getFollowersSynchronizationUrl(actorId),
              digest: computeFollowersDigest(onHost)
            })
          : null
      )
    }
    const header = headerByPrefix.get(prefix)
    if (header) headers.set(inbox, header)
  }
  return headers
}
