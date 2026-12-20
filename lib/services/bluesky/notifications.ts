// Pulls Bluesky notifications for a local actor's linked account and turns
// them into local notifications (with push and email alerts). Called from
// syncBlueskyHome after the Home timeline part of each successful run.
//
// The notification list itself comes from the user's PDS (it is the user's own
// data), but every stored post and author is re-read from the public AppView
// (./appview), never from the PDS's answer.
import crypto from 'node:crypto'

import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { resolveActorEmailBrand } from '@/lib/services/email/sender'
import { buildFollowEmail } from '@/lib/services/email/templates/follow'
import { buildLikeEmail } from '@/lib/services/email/templates/like'
import { buildMentionEmail } from '@/lib/services/email/templates/mention'
import { buildBoostEmail } from '@/lib/services/email/templates/reblog'
import { buildReplyEmail } from '@/lib/services/email/templates/reply'
import { createNotificationWithPolicy } from '@/lib/services/notifications/createNotificationWithPolicy'
import { followGroupKey } from '@/lib/services/notifications/followGrouping'
import {
  type EmailContent,
  sendNotificationAlerts
} from '@/lib/services/notifications/sendNotificationAlerts'
import { NotificationType } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type EditableStatus,
  StatusType,
  getOriginalStatus
} from '@/lib/types/domain/status'
import { BLUESKY_DID_PATTERN } from '@/lib/utils/accountHandle'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import {
  decideBlueskyLabels,
  parseBlueskyPostLabels
} from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { type BlueskyAgent, BlueskySessionChangedError } from './agent'
import { getPublicPosts, getPublicProfiles } from './appview'
import { isBlueskyAllowed } from './policy'
import {
  type BlueskyPostView,
  blueskyPostId,
  optionalString,
  parseAtUri,
  parseBlueskyPostView,
  storeBlueskyAuthor,
  storeBlueskyPostView
} from './records'
import {
  type BlueskyModerationPrefs,
  isBlueskyAuthorHidden,
  isBlueskyPostHiddenForViewer
} from './viewerModeration'

const PAGE_LIMIT = 50
const MAX_PAGES = 4
const POST_COLLECTION = 'app.bsky.feed.post'
const FOLLOW_COLLECTION = 'app.bsky.graph.follow'
const DEDUP_SCAN_LIMIT = 100

type PostReason = 'like' | 'repost' | 'reply' | 'mention' | 'quote'
type HandledReason = PostReason | 'follow'

type NotificationCandidate =
  | { reason: PostReason; authorDid: string; postUri: string }
  | { reason: 'follow'; authorDid: string }

type UnseenEntry = {
  indexedAt: number
  candidate: NotificationCandidate | null
  author?: unknown
}

const isHandledReason = (value: unknown): value is HandledReason =>
  value === 'like' ||
  value === 'repost' ||
  value === 'reply' ||
  value === 'mention' ||
  value === 'quote' ||
  value === 'follow'

export const parseCandidate = (
  item: Record<string, unknown>,
  userDid: string
): NotificationCandidate | null => {
  if (!isHandledReason(item.reason)) return null
  const authorDid = isRecord(item.author)
    ? optionalString(item.author.did)
    : undefined
  if (!authorDid || !BLUESKY_DID_PATTERN.test(authorDid)) return null
  if (authorDid === userDid) return null

  // A follow has no post: its uri is the follow record in the author's repo.
  if (item.reason === 'follow') {
    const at = parseAtUri(optionalString(item.uri) ?? '')
    if (!at || at.collection !== FOLLOW_COLLECTION || at.did !== authorDid) {
      return null
    }
    return { reason: 'follow', authorDid }
  }

  const postUri =
    item.reason === 'like' || item.reason === 'repost'
      ? optionalString(item.reasonSubject)
      : optionalString(item.uri)
  if (!postUri) return null
  const at = parseAtUri(postUri)
  if (!at || at.collection !== POST_COLLECTION) return null

  if (item.reason === 'like' || item.reason === 'repost') {
    if (at.did !== userDid) return null
  } else if (at.did !== authorDid) {
    return null
  }

  return { reason: item.reason, authorDid, postUri }
}

const readPublicPosts = async (uris: string[]) => {
  const views = new Map<string, BlueskyPostView>()
  if (uris.length === 0) return views
  for (const value of await getPublicPosts(uris)) {
    const post = parseBlueskyPostView(value)
    if (post) views.set(post.uri, post)
  }
  return views
}

const readPublicProfiles = async (dids: string[]) => {
  const profiles = new Map<string, Record<string, unknown>>()
  if (dids.length === 0) return profiles
  for (const value of await getPublicProfiles(dids)) {
    if (!isRecord(value)) continue
    const did = optionalString(value.did)
    if (did && BLUESKY_DID_PATTERN.test(did)) {
      profiles.set(did, value)
    }
  }
  return profiles
}

const extractRecordUri = (value: unknown): string | undefined =>
  isRecord(value) ? optionalString(value.uri) : undefined

const extractEmbedRecordUri = (embed: unknown): string | undefined => {
  if (!isRecord(embed)) return undefined
  if (
    embed.$type === 'app.bsky.embed.record' ||
    embed.$type === 'app.bsky.embed.record#view'
  ) {
    return extractRecordUri(embed.record)
  }
  if (
    embed.$type === 'app.bsky.embed.recordWithMedia' ||
    embed.$type === 'app.bsky.embed.recordWithMedia#view'
  ) {
    return isRecord(embed.record)
      ? extractRecordUri(embed.record.record)
      : undefined
  }
  return undefined
}

const extractQuotedRecordUri = (post: BlueskyPostView): string | undefined =>
  extractEmbedRecordUri(post.record.embed) ??
  extractEmbedRecordUri(post.view.embed)

// The user's post a notification is about: the liked or reposted post, the
// replied-to parent, or the quoted post.
const subjectUri = (
  candidate: NotificationCandidate,
  post: BlueskyPostView
): string | undefined => {
  switch (candidate.reason) {
    case 'like':
    case 'repost':
      return candidate.postUri
    case 'reply':
      return isRecord(post.record.reply)
        ? extractRecordUri(post.record.reply.parent)
        : undefined
    case 'quote':
      return extractQuotedRecordUri(post)
    case 'mention':
    case 'follow':
      return undefined
  }
}

// Whether `postUri` is the Bluesky copy of a post here that already told the
// user here: one that quotes the user's post, or mentions the user, here.
const notifiedByLocalPost = async (
  database: Database,
  actor: Actor,
  reason: 'quote' | 'mention',
  postUri: string
): Promise<boolean> => {
  const crosspost = await database.getBlueskyCrosspostByUri({ uri: postUri })
  if (!crosspost) return false
  const status = await database.getStatus({
    statusId: crosspost.statusId,
    withReplies: false
  })
  if (!status || status.type === StatusType.enum.Announce) return false
  if (reason === 'mention') {
    return status.tags.some(
      (tag) => tag.type === 'mention' && tag.value === actor.id
    )
  }
  // Any quote edge: one revoked later had already notified the user here.
  if (!status.quote) return false
  const quoted = await database.getStatus({
    statusId: status.quote.quotedStatusId,
    withReplies: false
  })
  return quoted?.actorId === actor.id
}

const postStatusId = (uri: string | undefined): string | null => {
  const at = uri ? parseAtUri(uri) : null
  return at?.collection === POST_COLLECTION
    ? blueskyPostId(at.did, at.rkey)
    : null
}

const isReplyToUser = (post: BlueskyPostView, userDid: string): boolean => {
  if (!isRecord(post.record.reply)) return false
  const parentUri = extractRecordUri(post.record.reply.parent)
  const rootUri = extractRecordUri(post.record.reply.root)
  return (
    (parentUri !== undefined && parseAtUri(parentUri)?.did === userDid) ||
    (rootUri !== undefined && parseAtUri(rootUri)?.did === userDid)
  )
}

const isMentionOfUser = (post: BlueskyPostView, userDid: string): boolean => {
  if (!Array.isArray(post.record.facets)) return false
  for (const facet of post.record.facets) {
    if (!isRecord(facet) || !Array.isArray(facet.features)) continue
    for (const feature of facet.features) {
      if (
        isRecord(feature) &&
        feature.$type === 'app.bsky.richtext.facet#mention' &&
        feature.did === userDid
      ) {
        return true
      }
    }
  }
  return false
}

const isQuoteOfUser = (post: BlueskyPostView, userDid: string): boolean => {
  const uri = extractQuotedRecordUri(post)
  return uri !== undefined && parseAtUri(uri)?.did === userDid
}

const postMatchesNotification = (
  candidate: NotificationCandidate,
  post: BlueskyPostView,
  userDid: string
): boolean => {
  switch (candidate.reason) {
    case 'like':
    case 'repost':
      return post.at.did === userDid
    case 'reply':
      return post.at.did === candidate.authorDid && isReplyToUser(post, userDid)
    case 'mention':
      return (
        post.at.did === candidate.authorDid && isMentionOfUser(post, userDid)
      )
    case 'quote':
      return post.at.did === candidate.authorDid && isQuoteOfUser(post, userDid)
    case 'follow':
      return false
  }
}

export const notificationSpec = (
  reason: HandledReason,
  statusId: string | null,
  subjectStatusId: string | null
): { type: NotificationType; groupKey: string } => {
  switch (reason) {
    case 'follow':
      // Bucketed by the day the notification is created here, like a local
      // follow: the Bluesky indexedAt can be days old after a sync gap.
      return {
        type: NotificationType.enum.follow,
        groupKey: followGroupKey(Date.now())
      }
    case 'like':
      return { type: NotificationType.enum.like, groupKey: `like:${statusId}` }
    case 'repost':
      return {
        type: NotificationType.enum.reblog,
        groupKey: `reblog:${statusId}`
      }
    case 'reply':
      return {
        type: NotificationType.enum.reply,
        groupKey: `reply:${subjectStatusId ?? statusId}`
      }
    case 'mention':
      return {
        type: NotificationType.enum.mention,
        groupKey: `mention:${statusId}`
      }
    case 'quote':
      return {
        type: NotificationType.enum.quote,
        groupKey: `quote:${subjectStatusId ?? statusId}`
      }
  }
}

const hasExistingNotification = async (
  database: Database,
  {
    actorId,
    type,
    sourceActorId,
    statusId
  }: {
    actorId: string
    type: NotificationType
    sourceActorId: string
    statusId?: string
  }
): Promise<boolean> => {
  const existing = await database.getNotifications({
    actorId,
    sourceActorId,
    types: [type],
    includeFiltered: true,
    limit: DEDUP_SCAN_LIMIT
  })
  // A follow has no statusId: any recent follow from the same account is the
  // same notification, so an unfollow and refollow does not notify twice.
  if (!statusId) return existing.length > 0
  return existing.some((notification) => notification.statusId === statusId)
}

const buildEmailForType = (
  type: NotificationType,
  params: {
    recipient: Actor
    brand: Awaited<ReturnType<typeof resolveActorEmailBrand>>
    actor: Actor
    status: EditableStatus
  }
) => {
  switch (type) {
    case NotificationType.enum.like:
      return buildLikeEmail(params)
    case NotificationType.enum.reblog:
      return buildBoostEmail(params)
    case NotificationType.enum.reply:
      return buildReplyEmail(params)
    case NotificationType.enum.mention:
      return buildMentionEmail(params)
    default:
      return null
  }
}

const dispatchNotificationAlerts = async (
  database: Database,
  {
    actor,
    type,
    sourceActorId,
    statusId,
    notificationId
  }: {
    actor: Actor
    type: NotificationType
    sourceActorId: string
    statusId?: string
    notificationId: string
  }
) => {
  try {
    const [targetActor, sourceActor, status] = await Promise.all([
      actor.account ? actor : database.getActorFromId({ id: actor.id }),
      database.getActorFromId({ id: sourceActorId }),
      statusId
        ? database.getStatus({ statusId, withReplies: false })
        : Promise.resolve(null)
    ])
    if (!sourceActor) return
    const editableStatus = status ? getOriginalStatus(status) : null
    let emailContent: EmailContent | undefined
    if (
      isLocalAccountActor(targetActor) &&
      (editableStatus || type === NotificationType.enum.follow)
    ) {
      const brand = await resolveActorEmailBrand(database, targetActor)
      const rendered = editableStatus
        ? buildEmailForType(type, {
            recipient: targetActor,
            brand,
            actor: sourceActor,
            status: editableStatus
          })
        : buildFollowEmail({
            recipient: targetActor,
            brand,
            actor: sourceActor
          })
      if (rendered) {
        emailContent = {
          recipientEmail: targetActor.account.email,
          ...rendered
        }
      }
    }
    sendNotificationAlerts({
      database,
      actorId: actor.id,
      sourceActorId,
      sourceActor,
      statusId,
      events: [
        {
          type,
          notificationId,
          ...(emailContent ? { emailContent } : null)
        }
      ]
    })
  } catch (error) {
    logger.warn({
      message: 'Failed to dispatch Bluesky notification alerts',
      actorId: actor.id,
      notificationId,
      err: toLoggableError(error)
    })
  }
}

// A follow has no post to store: the author is stored from the AppView and the
// notification is created like a local follow, with no statusId or followId.
const createFollowNotification = async (
  database: Database,
  actor: Actor,
  profile: Record<string, unknown>
): Promise<void> => {
  const sourceActorId = await storeBlueskyAuthor(database, profile, {
    full: true
  })
  if (!sourceActorId) return
  if (
    await hasExistingNotification(database, {
      actorId: actor.id,
      type: NotificationType.enum.follow,
      sourceActorId
    })
  ) {
    return
  }
  const { type, groupKey } = notificationSpec('follow', null, null)
  const notification = await createNotificationWithPolicy(database, {
    actorId: actor.id,
    type,
    sourceActorId,
    groupKey
  })
  if (notification && !notification.filtered) {
    await dispatchNotificationAlerts(database, {
      actor,
      type,
      sourceActorId,
      notificationId: notification.id
    })
  }
}

// Re-checks that the actor is still linked to the same DID before mutating
// seenAt or creating notifications: returns false if unlinked, throws on relink.
const ensureSameLink = async (
  database: Database,
  actorId: string,
  agentDid: string
): Promise<boolean> => {
  const link = await database.getBlueskyAccount({ actorId })
  if (!link) return false
  if (link.did !== agentDid) throw new BlueskySessionChangedError()
  return true
}

/**
 * Syncs Bluesky notifications (like, repost, reply, mention, quote, follow) for
 * a local actor into the local notifications table and dispatches push/email
 * alerts.
 *
 * When notificationsSeenAt is null, the watermark starts at the account link
 * time (account.createdAt), so nothing older than the link is copied while
 * notifications that arrived after linking (even if earlier Home syncs failed)
 * are preserved. Unseen notifications (indexedAt > seenAt) are processed
 * oldest-first, re-reading every stored post and author from the public AppView.
 */
// Tries before a notification that keeps failing to store is skipped.
export const BLUESKY_NOTIFICATION_ATTEMPTS = {
  limit: 3,
  windowMs: 24 * 60 * 60 * 1000
}

// Counts a failed attempt to store one notification; true once it has used
// up its tries (a rate-limit row keyed by actor and notification).
const notificationGivenUp = async (
  database: Database,
  actor: Actor,
  uri: string
): Promise<boolean> => {
  const digest = crypto
    .createHash('sha256')
    .update(`${actor.id}\n${uri}`)
    .digest('hex')
  const attempt = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-notification-attempt:${digest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    limit: BLUESKY_NOTIFICATION_ATTEMPTS.limit - 1,
    windowMs: BLUESKY_NOTIFICATION_ATTEMPTS.windowMs
  })
  return !attempt.allowed
}

export const syncBlueskyNotifications = async (
  database: Database,
  actor: Actor,
  agent: BlueskyAgent,
  prefs: BlueskyModerationPrefs | null = null
): Promise<void> => {
  if (!(await isBlueskyAllowed(database))) return

  // Without the viewer's own preferences nothing is skipped: a skipped
  // notification is never fetched again, while the list still hides it.
  const labelPrefs = prefs?.labels ?? null

  const account = await database.getBlueskyAccount({ actorId: actor.id })
  if (!account) return
  if (account.did !== agent.did) throw new BlueskySessionChangedError()

  const seenAt = account.notificationsSeenAt ?? account.createdAt
  const unseen: UnseenEntry[] = []
  let cursor: string | undefined
  let reachedSeenAt = false
  let hasMore = false

  pages: for (let page = 0; page < MAX_PAGES; page++) {
    const response = await agent.get<{
      notifications?: unknown
      cursor?: unknown
    }>('app.bsky.notification.listNotifications', {
      limit: PAGE_LIMIT,
      cursor
    })
    const list = (
      Array.isArray(response?.notifications) ? response.notifications : []
    ).slice(0, PAGE_LIMIT)
    for (const item of list) {
      if (!isRecord(item)) continue
      const indexedAt = Date.parse(optionalString(item.indexedAt) ?? '')
      if (!Number.isFinite(indexedAt)) continue
      if (indexedAt <= seenAt) {
        reachedSeenAt = true
        break pages
      }
      unseen.push({
        indexedAt,
        candidate: isBlueskyAuthorHidden(item.author)
          ? null
          : parseCandidate(item, agent.did),
        author: item.author
      })
    }
    cursor = optionalString(response?.cursor)
    if (!cursor || list.length === 0) break
    if (page === MAX_PAGES - 1) {
      hasMore = true
    }
  }

  // shortcut: a burst over 200 per sync interval keeps the newest 200; store
  // the listNotifications cursor if that ever matters.
  if (hasMore && !reachedSeenAt) {
    logger.info({
      message:
        'Bluesky notification sync hit the page cap before reaching the last seen timestamp; older notifications in the gap were skipped',
      actorId: actor.id,
      pages: MAX_PAGES,
      readCount: unseen.length
    })
  }

  if (unseen.length === 0) {
    if (account.notificationsSeenAt === null) {
      if (!(await ensureSameLink(database, actor.id, agent.did))) return
      await database.updateBlueskyNotificationsSeenAt({
        actorId: actor.id,
        seenAt
      })
    }
    return
  }

  const candidates = unseen
    .map((entry) => entry.candidate)
    .filter((c): c is NotificationCandidate => c !== null)

  const [profiles, posts] = await Promise.all([
    readPublicProfiles(candidates.map((c) => c.authorDid)),
    // A follow has no post: its uri is the follow record, never a post.
    readPublicPosts(
      candidates.flatMap((c) => (c.reason === 'follow' ? [] : [c.postUri]))
    )
  ])

  // Oldest first so notifications arrive in order and seenAt advances safely.
  const ordered = [...unseen]
    .reverse()
    .sort((a, b) => a.indexedAt - b.indexedAt)

  for (let index = 0; index < ordered.length; index++) {
    const entry = ordered[index]
    const { candidate } = entry

    if (candidate) {
      if (!(await ensureSameLink(database, actor.id, agent.did))) return
      const profile = profiles.get(candidate.authorDid)
      const candidateKey =
        candidate.reason === 'follow'
          ? `${candidate.reason}:${candidate.authorDid}`
          : `${candidate.reason}:${candidate.authorDid}:${candidate.postUri}`
      const candidateUri =
        candidate.reason === 'follow' ? candidateKey : candidate.postUri
      try {
        if (candidate.reason === 'follow') {
          if (profile) await createFollowNotification(database, actor, profile)
        } else {
          const post = posts.get(candidate.postUri)
          const fromLocalCopy =
            (candidate.reason === 'quote' || candidate.reason === 'mention') &&
            (await notifiedByLocalPost(
              database,
              actor,
              candidate.reason,
              candidate.postUri
            ))
          if (
            !fromLocalCopy &&
            profile &&
            post &&
            (candidate.reason === 'like' ||
              candidate.reason === 'repost' ||
              (!isBlueskyPostHiddenForViewer(
                { ...post.view, author: entry.author },
                prefs,
                agent.did
              ) &&
                !(
                  labelPrefs &&
                  decideBlueskyLabels(
                    parseBlueskyPostLabels(post.view),
                    labelPrefs,
                    { signedIn: true }
                  )?.action === 'hide'
                ))) &&
            postMatchesNotification(candidate, post, agent.did)
          ) {
            const sourceActorId = await storeBlueskyAuthor(database, profile, {
              full: true
            })
            // Always the Bluesky post, also when it is the copy of a local post:
            // a like or repost of the copy is on the copy (shown with a Bluesky
            // badge, its own group beside the fediverse likes), and a reply or
            // quote of it groups under the copy.
            const statusId = sourceActorId
              ? await storeBlueskyPostView(database, post)
              : null

            if (sourceActorId && statusId) {
              const { type, groupKey } = notificationSpec(
                candidate.reason,
                statusId,
                postStatusId(subjectUri(candidate, post))
              )
              const duplicate = await hasExistingNotification(database, {
                actorId: actor.id,
                type,
                sourceActorId,
                statusId
              })
              if (!duplicate) {
                const notification = await createNotificationWithPolicy(
                  database,
                  {
                    actorId: actor.id,
                    type,
                    sourceActorId,
                    statusId,
                    groupKey
                  }
                )
                if (notification && !notification.filtered) {
                  // The notification is saved: a failed push or email must not
                  // undo or block it.
                  await dispatchNotificationAlerts(database, {
                    actor,
                    type,
                    sourceActorId,
                    statusId,
                    notificationId: notification.id
                  }).catch((error: unknown) => {
                    logger.warn({
                      message: 'Could not send a Bluesky notification alert',
                      actorId: actor.id,
                      err: toLoggableError(error)
                    })
                  })
                }
              }
            }
          }
        }
      } catch (error) {
        if (error instanceof BlueskySessionChangedError) throw error
        // A failure may be passing (a dropped connection) or about this one
        // notification (a record that can never be stored): stop before the
        // watermark so it is retried, but give up on it after a few tries so
        // it cannot block every later one.
        if (!(await notificationGivenUp(database, actor, candidateKey))) {
          logger.warn({
            message:
              'Could not store a Bluesky notification; retrying it next sync',
            actorId: actor.id,
            uri: candidateUri,
            err: toLoggableError(error)
          })
          throw error
        }
        logger.error({
          message: 'Skipped a Bluesky notification that could not be stored',
          actorId: actor.id,
          uri: candidateUri,
          err: toLoggableError(error)
        })
      }
    }

    // Advance seenAt once every notification sharing this timestamp is done,
    // so a crash between same-millisecond items never drops the rest while
    // dedup protects any already-created row on retry.
    const next = ordered[index + 1]
    if (!next || next.indexedAt > entry.indexedAt) {
      if (!(await ensureSameLink(database, actor.id, agent.did))) return
      await database.updateBlueskyNotificationsSeenAt({
        actorId: actor.id,
        seenAt: entry.indexedAt
      })
    }
  }
}
