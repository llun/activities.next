import { Database } from '@/lib/database/types'
import { FORWARD_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { getLocalDomainMatcher } from '@/lib/services/domains/localDomains'
import { getPaidDomain } from '@/lib/services/domains/localScope'
import { filterFederatedUrls } from '@/lib/services/federation/domainPolicy'
import { JobMessage } from '@/lib/services/queue/type'
import { normalizeActorId, toRecipientArray } from '@/lib/utils/activitypub'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT
} from '@/lib/utils/activitystream'

export const isPublicAudience = (
  to?: string[] | string | null,
  cc?: string[] | string | null
): boolean => {
  const recipients = [...toRecipientArray(to), ...toRecipientArray(cc)]
  return recipients.some(
    (recipient) =>
      recipient === ACTIVITY_STREAM_PUBLIC ||
      recipient === ACTIVITY_STREAM_PUBLIC_COMPACT ||
      recipient === 'as:Public' ||
      recipient === 'https://www.w3.org/ns/activitystreams#Public'
  )
}

export interface IsDirectDeliveryParams {
  message: JobMessage
  authorActorId: string
  activityId?: string
}

export const isDirectDelivery = ({
  message,
  authorActorId,
  activityId
}: IsDirectDeliveryParams): boolean => {
  if (!message.verifiedSenderActorId) return false

  const normalizedSender = normalizeActorId(message.verifiedSenderActorId)
  const normalizedAuthor = normalizeActorId(authorActorId)
  if (
    !normalizedSender ||
    !normalizedAuthor ||
    normalizedSender !== normalizedAuthor
  ) {
    return false
  }

  if (
    activityId?.endsWith('#forwarded') ||
    activityId?.includes('#forwarded')
  ) {
    return false
  }
  if (typeof message.id === 'string' && message.id.includes('#forwarded')) {
    return false
  }
  if ((message as unknown as { forwarded?: boolean }).forwarded) {
    return false
  }

  return true
}

export interface GetForwardingTargetLocalActorIdsParams {
  database: Database
  inReplyTo?: string | null
  tags?: unknown
  to?: string[] | string | null
  cc?: string[] | string | null
}

export const getForwardingTargetLocalActorIds = async ({
  database,
  inReplyTo,
  tags,
  to,
  cc
}: GetForwardingTargetLocalActorIdsParams): Promise<string[]> => {
  const targetLocalActorIds = new Set<string>()

  if (inReplyTo) {
    try {
      const repliedStatus = await database.getStatus({
        statusId: inReplyTo,
        withReplies: false
      })
      if (repliedStatus) {
        const author = await database.getActorFromId({
          id: repliedStatus.actorId
        })
        if (author?.privateKey) {
          targetLocalActorIds.add(author.id)
        }
      }
    } catch {
      // Ignore lookup errors
    }
  }

  const rawTags = Array.isArray(tags) ? tags : tags ? [tags] : []
  for (const tag of rawTags) {
    if (tag && typeof tag === 'object') {
      const typedTag = tag as { type?: string; href?: string; value?: string }
      if (typedTag.type === 'Mention' || typedTag.type === 'mention') {
        const mentionActorId = typedTag.href || typedTag.value
        if (mentionActorId) {
          const actor = await database.getActorFromId({ id: mentionActorId })
          if (actor?.privateKey) {
            targetLocalActorIds.add(actor.id)
          }
        }
      }
    }
  }

  const recipients = [...toRecipientArray(to), ...toRecipientArray(cc)].filter(
    (recipient) =>
      recipient !== ACTIVITY_STREAM_PUBLIC &&
      recipient !== ACTIVITY_STREAM_PUBLIC_COMPACT &&
      recipient !== 'as:Public' &&
      recipient !== 'https://www.w3.org/ns/activitystreams#Public' &&
      !recipient.endsWith('/followers')
  )

  for (const recipient of recipients) {
    const actor = await database.getActorFromId({ id: recipient })
    if (actor?.privateKey) {
      targetLocalActorIds.add(actor.id)
    }
  }

  return [...targetLocalActorIds]
}

export interface ForwardingGroup {
  targetLocalActorIds: string[]
  // Set for the profiles of a paid domain (`JobMessage.signingDomain`).
  signingDomain?: string
  // Keeps the job ids of one activity's groups apart; '' for the first.
  idSuffix: string
}

/**
 * The profiles an activity is forwarded for, split so that one delivery never
 * covers two sides of a paid domain: its followers' servers get it signed by a
 * profile of the domain they follow. One group when no domain sells a plan.
 */
export const groupForwardingTargets = async (
  database: Database,
  targetLocalActorIds: string[]
): Promise<ForwardingGroup[]> => {
  if (targetLocalActorIds.length === 0) return []
  if ((await database.getPaidDomainNames()).length === 0) {
    return [{ targetLocalActorIds, idSuffix: '' }]
  }

  const actors = await database.getActorsFromIds({ ids: targetLocalActorIds })
  const domains = new Map(actors.map((actor) => [actor.id, actor.domain]))
  const groups = new Map<string, string[]>()
  for (const id of targetLocalActorIds) {
    const signingDomain = (await getPaidDomain(database, domains.get(id))) ?? ''
    groups.set(signingDomain, [...(groups.get(signingDomain) ?? []), id])
  }
  return [...groups].map(([signingDomain, ids], index) => ({
    targetLocalActorIds: ids,
    ...(signingDomain ? { signingDomain } : {}),
    idSuffix: index === 0 ? '' : `-group-${index}`
  }))
}

export interface ResolveForwardingInboxesParams {
  database: Database
  targetLocalActorIds: string[]
  authorActorId: string
  to?: string[] | string | null
  cc?: string[] | string | null
}

export const resolveForwardingInboxes = async ({
  database,
  targetLocalActorIds,
  authorActorId,
  to,
  cc
}: ResolveForwardingInboxesParams): Promise<string[]> => {
  if (targetLocalActorIds.length === 0) return []

  const rawInboxes: string[] = []
  for (const localActorId of targetLocalActorIds) {
    const inboxes = await database.getFollowersInbox({
      targetActorId: localActorId
    })
    rawInboxes.push(...inboxes)
  }

  const validInboxes = [...new Set(rawInboxes.filter(Boolean))]
  if (validInboxes.length === 0) return []

  let authorHost = ''
  try {
    authorHost = new URL(authorActorId).host.toLowerCase()
  } catch {
    // ignore
  }

  const explicitRecipientActorIds = [
    ...new Set([...toRecipientArray(to), ...toRecipientArray(cc)])
  ].filter(
    (recipient) =>
      recipient !== ACTIVITY_STREAM_PUBLIC &&
      recipient !== ACTIVITY_STREAM_PUBLIC_COMPACT &&
      recipient !== 'as:Public' &&
      recipient !== 'https://www.w3.org/ns/activitystreams#Public' &&
      !recipient.endsWith('/followers')
  )

  const explicitRecipientInboxes = new Set<string>()
  if (explicitRecipientActorIds.length > 0) {
    const explicitActors = await database.getActorsFromIds({
      ids: explicitRecipientActorIds
    })
    for (const actor of explicitActors) {
      if (actor.sharedInboxUrl)
        explicitRecipientInboxes.add(actor.sharedInboxUrl)
      if (actor.inboxUrl) explicitRecipientInboxes.add(actor.inboxUrl)
    }
    for (const id of explicitRecipientActorIds) {
      if (id.includes('/inbox')) {
        explicitRecipientInboxes.add(id)
      }
    }
  }

  // Never forward to an inbox on any domain this server serves: that would
  // only send the activity back to this server. Comparing against the primary
  // host alone forwarded to ourselves whenever a follower's inbox was on a
  // trusted host.
  const isLocal = await getLocalDomainMatcher(database)

  const filteredInboxes = validInboxes.filter((inbox) => {
    try {
      const inboxUrl = new URL(inbox)
      const inboxHost = inboxUrl.host.toLowerCase()

      if (isLocal(inbox)) return false
      if (authorHost && inboxHost === authorHost) return false
      if (explicitRecipientInboxes.has(inbox)) return false

      return true
    } catch {
      return false
    }
  })

  return filterFederatedUrls(database, filteredInboxes)
}

export interface ShouldForwardActivityParams {
  message: JobMessage
  authorActorId: string
  activityId?: string
  to?: string[] | string | null
  cc?: string[] | string | null
}

export const shouldForwardActivity = ({
  message,
  authorActorId,
  activityId,
  to,
  cc
}: ShouldForwardActivityParams): boolean => {
  if (!isPublicAudience(to, cc)) return false
  if (!isDirectDelivery({ message, authorActorId, activityId })) return false

  return true
}

// One forwarded activity fans out to every follower inbox of the local actors
// it targets, and any federated actor can trigger that by mentioning or
// replying to a popular local account. Split the fan-out across job messages so
// no single message outgrows a queue provider's size limit or a single job run.
export const MAX_FORWARD_INBOXES_PER_JOB = 100

export interface GetForwardActivityJobMessagesParams {
  // The dedup id of the first message; later chunks append `-<n>`.
  id: string
  activity: Record<string, unknown>
  inboxes: string[]
  localActorId?: string
  signingDomain?: string
}

export const getForwardActivityJobMessages = ({
  id,
  activity,
  inboxes,
  localActorId,
  signingDomain
}: GetForwardActivityJobMessagesParams): JobMessage[] => {
  const messages: JobMessage[] = []
  for (
    let start = 0;
    start < inboxes.length;
    start += MAX_FORWARD_INBOXES_PER_JOB
  ) {
    const chunkIndex = start / MAX_FORWARD_INBOXES_PER_JOB
    messages.push({
      id: chunkIndex === 0 ? id : `${id}-${chunkIndex}`,
      name: FORWARD_ACTIVITY_JOB_NAME,
      ...(signingDomain ? { signingDomain } : {}),
      data: {
        activity,
        inboxes: inboxes.slice(start, start + MAX_FORWARD_INBOXES_PER_JOB),
        localActorId
      }
    })
  }
  return messages
}
