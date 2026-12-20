// Replying to or quoting a Bluesky post, and deleting the viewer's own
// Bluesky post. A reply or quote is stored here at once, addressed to its
// author only, and written to the user's linked PDS by a queue job
// (replyWrite.ts). The parent, quoted post and mention DIDs come from the
// public AppView, never from the PDS. Never creates an ActivityPub note or
// enqueues an ActivityPub delivery.
import crypto from 'node:crypto'

import {
  IdempotencyConflictError,
  IdempotencyDeletedError
} from '@/lib/database/domains/idempotency/types'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import {
  getAttachmentsFromMediaIds,
  toCanonicalMediaId
} from '@/lib/services/statuses/mediaIds'
import type { Actor } from '@/lib/types/domain/actor'
import { isBlueskyStatus } from '@/lib/types/domain/status'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import {
  BLUESKY_MAX_GRAPHEMES,
  BLUESKY_MAX_UTF8_BYTES,
  BLUESKY_QUOTE_DISABLED_MESSAGE,
  BLUESKY_QUOTE_TOO_LONG_MESSAGE,
  BLUESKY_REPLY_DISABLED_MESSAGE,
  BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE,
  BLUESKY_TOO_LONG_MESSAGE,
  countBlueskyGraphemes,
  countBlueskyUtf8Bytes
} from '@/lib/utils/blueskyText'
import {
  MENTION_GLOBAL_REGEX,
  type MentionMatchGroup
} from '@/lib/utils/text/convertMarkdownText'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskyActionError } from './actionErrors'
import {
  BlueskyRequestError,
  BlueskySessionChangedError,
  getBlueskyAgent
} from './agent'
import { getPublicProfiles } from './appview'
import {
  GRAPHIC_MEDIA_LABEL,
  MAX_CROSSPOST_GALLERY_ITEMS,
  QUOTE_EMBED_TYPE
} from './crosspost'
import {
  type FediverseMention,
  prepareFediverseMentions,
  resolveFediverseMentions
} from './fediverseMentions'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import { POST_COLLECTION } from './postRecord'
import {
  blueskyActorId,
  blueskyPostId,
  blueskyPostToHtml,
  blueskyPostUriFromId,
  optionalString,
  parseAtUri,
  quotedPostLinkParagraph,
  storeBlueskyAuthor
} from './records'
import { withReplyLock } from './replyLock'
import {
  BLUESKY_REPLY_REFUSED_MESSAGE,
  PENDING_REPLY_IMAGES_TYPE,
  enqueueBlueskyReplyWrite,
  readPublicPostByUri
} from './replyWrite'
import { buildBlueskyFacets, normalizeBlueskyMentions } from './richText'
import { deterministicTid } from './tid'
import {
  isBlueskyQuoteDisabled,
  isBlueskyReplyDisabled,
  readBlueskyViewerPosts
} from './viewerModeration'

export { BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE }

export { BLUESKY_REPLY_LOCK_PREFIX } from './replyLock'
export const BLUESKY_REPLY_BUSY_MESSAGE =
  'Another reply is being posted. Try again in a moment.'
export const BLUESKY_DELETE_BUSY_MESSAGE =
  'Another Bluesky change is in progress. Try again in a moment.'
export const BLUESKY_EDIT_REFUSED_MESSAGE = 'Edits are not sent to Bluesky.'
export const BLUESKY_REPLY_RATE_LIMIT_MESSAGE =
  'Too many Bluesky replies. Try again in a few minutes.'
export const BLUESKY_REPLY_RATE_LIMIT = {
  limit: 30,
  windowMs: 15 * 60 * 1000
}

export class BlueskyReplyRateLimitError extends Error {
  readonly status = 429 as const

  constructor(message = BLUESKY_REPLY_RATE_LIMIT_MESSAGE) {
    super(message)
    this.name = 'BlueskyReplyRateLimitError'
  }
}

export type ReplyToBlueskyPostResult =
  { stored: true; statusId: string } | { stored: false }

const NOT_LINKED_DELETE =
  'Link a Bluesky account in Settings › Other networks to delete Bluesky posts.'
const PARENT_NOT_ON_APPVIEW =
  'Bluesky could not find the post you are replying to.'
const QUOTED_NOT_ON_APPVIEW = 'Bluesky could not find the post you are quoting.'
// The viewer's own reply or quote that PostBlueskyReplyJob has not written yet
// (its stored record has no cid) cannot be replied to or quoted.
const TARGET_PENDING =
  'This post is still being posted to Bluesky. Try again in a moment.'

// What a refusal calls the post: a reply (that may also quote a post), or a
// quote that replies to nothing. A reply's wording is unchanged.
type BlueskyWriteKind = 'reply' | 'quote'

const refusals = (kind: BlueskyWriteKind) => {
  const plural = kind === 'reply' ? 'replies' : 'quotes'
  const capitalized = kind === 'reply' ? 'Reply' : 'Quote'
  return {
    notLinked: `Link a Bluesky account in Settings › Other networks to ${kind === 'reply' ? 'reply to' : 'quote'} Bluesky posts.`,
    visibility: `${kind === 'reply' ? 'Replies to' : 'Quotes of'} Bluesky posts are public: Bluesky has no followers-only or direct posts.`,
    tooManyImages: `A Bluesky ${kind} takes at most ${MAX_CROSSPOST_GALLERY_ITEMS} images.`,
    onlyImages: `A Bluesky ${kind} takes images only.`,
    mediaNotFound: `An image in this ${kind} could not be found.`,
    poll: `Polls in Bluesky ${plural} are not supported.`,
    spoiler: `Content warnings are not supported on Bluesky ${plural}.`,
    emptyText: `${capitalized} text cannot be empty.`,
    tooLong:
      kind === 'reply'
        ? BLUESKY_TOO_LONG_MESSAGE
        : BLUESKY_QUOTE_TOO_LONG_MESSAGE,
    notSaved: `Your ${kind} could not be saved. Try again.`
  }
}

/**
 * A reply to a Bluesky post (`parentStatusId`), a quote of one
 * (`quotedStatusId`), or a reply that quotes one (both). At least one is set.
 */
export interface ReplyToBlueskyPostInput {
  parentStatusId?: string
  quotedStatusId?: string
  text: string
  visibility?: string
  mediaIds?: string[]
  poll?: unknown
  spoilerText?: string | null
  sensitive?: boolean
  language?: string | null
  idempotency?: {
    key: string
    contentHash: string
  }
}

type StrongRef = { uri: string; cid: string }

const requireAgent = async (
  database: Database,
  actor: Actor,
  notLinkedMessage: string
) => {
  const agent = await getBlueskyAgent(database, actor)
  if (!agent) throw new BlueskyActionError(notLinkedMessage)
  return agent
}

export const isTooLongForBluesky = (text: string) =>
  countBlueskyGraphemes(text) > BLUESKY_MAX_GRAPHEMES ||
  countBlueskyUtf8Bytes(text) > BLUESKY_MAX_UTF8_BYTES

// At most this many distinct mentions are looked up for one reply.
const MAX_REPLY_MENTION_LOOKUPS = 20

const validateReplyInput = (
  input: ReplyToBlueskyPostInput,
  normalizedText: string,
  refused: ReturnType<typeof refusals>
) => {
  if (
    input.visibility !== undefined &&
    input.visibility !== 'public' &&
    input.visibility !== 'unlisted'
  ) {
    throw new BlueskyActionError(refused.visibility)
  }
  const mediaCount = input.mediaIds?.length ?? 0
  if (mediaCount > MAX_CROSSPOST_GALLERY_ITEMS) {
    throw new BlueskyActionError(refused.tooManyImages)
  }
  if (input.poll) {
    throw new BlueskyActionError(refused.poll)
  }
  if (input.spoilerText && input.spoilerText.trim().length > 0) {
    throw new BlueskyActionError(refused.spoiler)
  }
  // Bluesky takes a post of images alone.
  if (mediaCount === 0 && normalizedText.trim().length === 0) {
    throw new BlueskyActionError(refused.emptyText)
  }
  if (isTooLongForBluesky(normalizedText)) {
    throw new BlueskyActionError(refused.tooLong)
  }
}

const extractReplyRoot = (
  record: Record<string, unknown>
): StrongRef | null => {
  if (!isRecord(record.reply) || !isRecord(record.reply.root)) return null
  const uri = optionalString(record.reply.root.uri)
  const cid = optionalString(record.reply.root.cid)
  if (!uri || !cid) return null
  const parsed = parseAtUri(uri)
  if (!parsed || parsed.collection !== POST_COLLECTION) return null
  return { uri, cid }
}

/**
 * Whether the reply an Idempotency-Key names is gone for good: deleted here or
 * on Bluesky (its uri is tombstoned), or not a Bluesky reply at all. A retry
 * of its key then answers 410 like any deleted status. Otherwise the key is
 * one recorded before replies were stored first, for a reply on Bluesky that
 * a sync has not stored yet.
 */
export const isDeletedBlueskyReply = async (
  database: Database,
  statusId: string
): Promise<boolean> => {
  if (!isBlueskyId(statusId)) return true
  const uri = blueskyPostUriFromId(statusId)
  return uri ? database.isBlueskyRecordTombstoned({ uri }) : true
}

// The fediverse accounts the reply mentions, looked up in this database only:
// a reply to a Bluesky post has no stored tags, and no network read is made for
// one. A bare `@user` means an account on the author's own domain.
const replyMentions = async (
  database: Database,
  actor: Actor,
  text: string
): Promise<FediverseMention[]> => {
  const candidates = new Map<
    string,
    { name: string; username: string; domain: string }
  >()
  for (const match of text.matchAll(MENTION_GLOBAL_REGEX)) {
    const { username, domain } = match.groups as MentionMatchGroup
    const name = match[0].trim()
    const key = name.toLowerCase()
    if (candidates.has(key)) continue
    if (candidates.size >= MAX_REPLY_MENTION_LOOKUPS) break
    candidates.set(key, {
      name,
      username,
      domain: domain ?? actor.domain
    })
  }
  const found = await Promise.all(
    [...candidates.values()].map(async ({ name, username, domain }) => {
      const mentioned = await database.getActorFromUsername({
        username,
        domain
      })
      return mentioned ? { name, actorId: mentioned.id } : null
    })
  )
  return resolveFediverseMentions(
    database,
    actor,
    found.filter((mention): mention is FediverseMention => mention !== null)
  )
}

/**
 * The text and facets of a post written to Bluesky from `normalizedText`
 * (already checked, its mentions normalized): links, #tags and @handles become
 * facets, and a fediverse `@user@domain` stored here is linked as on a
 * cross-post.
 */
export const buildBlueskyPostText = async (
  database: Database,
  actor: Actor,
  normalizedText: string
) => {
  const mentions = await replyMentions(database, actor, normalizedText)
  let prepared = prepareFediverseMentions(normalizedText, mentions)
  // A handle longer than the fediverse name it replaces must not push a post
  // that fits over the limit: keep the typed names, linked by their facets.
  if (isTooLongForBluesky(prepared.text)) {
    prepared = prepareFediverseMentions(normalizedText, mentions, {
      rewrite: false
    })
  }
  const text = prepared.text
  return { text, facets: await buildBlueskyFacets(text, prepared) }
}

// The reply's images: the actor's own uploaded media rows, images only.
const readReplyImages = async (
  database: Database,
  actor: Actor,
  mediaIds: string[],
  refused: ReturnType<typeof refusals>
) => {
  if (mediaIds.length === 0) return []
  const attachments = await getAttachmentsFromMediaIds(
    database,
    actor,
    mediaIds
  )
  if (!attachments) throw new BlueskyActionError(refused.mediaNotFound)
  if (
    attachments.some(
      (attachment) => !attachment.mediaType.toLowerCase().startsWith('image/')
    )
  ) {
    throw new BlueskyActionError(refused.onlyImages)
  }
  return attachments
}

// A stored Bluesky post named by `statusId` that `actor` may read, and its
// record; a 404 when there is none (the route checks the same, this keeps
// any other caller from quoting or answering a post it cannot see).
const readStoredBlueskyPost = async (
  database: Database,
  actor: Actor,
  statusId: string
) => {
  const status = await database.getStatus({ statusId, withReplies: false })
  const record =
    status && isBlueskyStatus(status)
      ? await database.getBlueskyRecordByStatusId({ statusId: status.id })
      : null
  if (
    !status ||
    !record ||
    !(await canActorReadStatus({ database, status, currentActor: actor }))
  ) {
    throw new BlueskyActionError('Record not found', 404)
  }
  return { status, record }
}

const writeReply = async (
  database: Database,
  actor: Actor,
  input: ReplyToBlueskyPostInput
): Promise<ReplyToBlueskyPostResult & { created?: true }> => {
  // Re-check Idempotency-Key inside the per-actor reply lock so a concurrent
  // retry that arrived while the first request was posting sees the recorded
  // key instead of creating a second reply on Bluesky.
  if (input.idempotency) {
    const existingKey = await database.getIdempotencyKey({
      actorId: actor.id,
      key: input.idempotency.key
    })
    if (existingKey) {
      if (
        existingKey.contentHash !== null &&
        existingKey.contentHash !== input.idempotency.contentHash
      ) {
        throw new IdempotencyConflictError()
      }
      const existingStatus = await database.getStatus({
        statusId: existingKey.statusId,
        currentActorId: actor.id,
        withReplies: false
      })
      if (existingStatus) {
        return { stored: true, statusId: existingStatus.id }
      }
      // A retry of a reply Bluesky refused answers with why, not with a
      // second try: its author was told and has the text in Notifications.
      const write = await database.getBlueskyReplyWrite({
        statusId: existingKey.statusId
      })
      if (write?.state === 'failed') {
        throw new BlueskyActionError(
          write.error ?? BLUESKY_REPLY_REFUSED_MESSAGE
        )
      }
      if (!(await isDeletedBlueskyReply(database, existingKey.statusId))) {
        return { stored: false }
      }
      throw new IdempotencyDeletedError(existingKey.statusId)
    }
  }

  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  const kind: BlueskyWriteKind = input.parentStatusId ? 'reply' : 'quote'
  const refused = refusals(kind)
  const normalizedText = normalizeBlueskyMentions(input.text)
  // Checked as typed first; the mention lookups wait until every other check
  // has passed, so a refused reply costs none.
  validateReplyInput(input, normalizedText, refused)

  if (!input.parentStatusId && !input.quotedStatusId) {
    throw new BlueskyActionError('Record not found', 404)
  }
  const parentPost = input.parentStatusId
    ? await readStoredBlueskyPost(database, actor, input.parentStatusId)
    : null
  const quotedPost = input.quotedStatusId
    ? await readStoredBlueskyPost(database, actor, input.quotedStatusId)
    : null
  if (parentPost?.record.cid === '' || quotedPost?.record.cid === '') {
    throw new BlueskyActionError(TARGET_PENDING)
  }

  const images = await readReplyImages(
    database,
    actor,
    input.mediaIds ?? [],
    refused
  )

  const actorDigest = crypto.createHash('sha256').update(actor.id).digest('hex')
  const budget = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-reply:${actorDigest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    ...BLUESKY_REPLY_RATE_LIMIT
  })
  if (!budget.allowed) {
    throw new BlueskyReplyRateLimitError()
  }

  const agent = await requireAgent(database, actor, refused.notLinked)

  const [parentView, quotedView] = await Promise.all([
    parentPost ? readPublicPostByUri(parentPost.record.uri) : null,
    quotedPost ? readPublicPostByUri(quotedPost.record.uri) : null
  ])
  if (parentPost && !parentView) {
    throw new BlueskyActionError(PARENT_NOT_ON_APPVIEW)
  }
  if (quotedPost && !quotedView) {
    throw new BlueskyActionError(QUOTED_NOT_ON_APPVIEW)
  }
  // The PDS accepts replies and quotes the AppView then hides or detaches:
  // gated ones, and ones of a post Bluesky does not show this viewer (a block
  // either way).
  const viewerPosts = await readBlueskyViewerPosts(agent, [
    ...(parentPost ? [parentPost.record.uri] : []),
    ...(quotedPost ? [quotedPost.record.uri] : [])
  ])
  if (
    viewerPosts &&
    parentPost &&
    (!viewerPosts.has(parentPost.record.uri) ||
      isBlueskyReplyDisabled(viewerPosts.get(parentPost.record.uri)))
  ) {
    throw new BlueskyActionError(BLUESKY_REPLY_DISABLED_MESSAGE)
  }
  if (
    viewerPosts &&
    quotedPost &&
    (!viewerPosts.has(quotedPost.record.uri) ||
      isBlueskyQuoteDisabled(viewerPosts.get(quotedPost.record.uri)))
  ) {
    throw new BlueskyActionError(BLUESKY_QUOTE_DISABLED_MESSAGE)
  }
  const parent: StrongRef | null =
    parentPost && parentView
      ? { uri: parentPost.record.uri, cid: parentView.cid }
      : null
  const root: StrongRef | null = parent
    ? (extractReplyRoot(parentView?.record ?? {}) ?? parent)
    : null
  const quoted: StrongRef | null =
    quotedPost && quotedView
      ? { uri: quotedPost.record.uri, cid: quotedView.cid }
      : null
  const quotedAt = quoted ? parseAtUri(quoted.uri) : null

  const { text, facets } = await buildBlueskyPostText(
    database,
    actor,
    normalizedText
  )
  const createdAt = new Date().toISOString()
  const language = input.language?.trim()
  const isSensitive = Boolean(input.sensitive) && images.length > 0
  const record: Record<string, unknown> = {
    $type: POST_COLLECTION,
    text,
    ...(facets.length > 0 ? { facets } : {}),
    ...(parent && root ? { reply: { root, parent } } : {}),
    // The job uploads the images and puts their embed here (replyWrite.ts),
    // with the quoted post beside them when there is one.
    ...(images.length > 0
      ? {
          embed: {
            $type: PENDING_REPLY_IMAGES_TYPE,
            mediaIds: images.map((image) => image.id),
            ...(quoted ? { quote: quoted } : {})
          }
        }
      : quoted
        ? { embed: { $type: QUOTE_EMBED_TYPE, record: quoted } }
        : {}),
    ...(isSensitive
      ? {
          labels: {
            $type: 'com.atproto.label.defs#selfLabels',
            values: [{ val: GRAPHIC_MEDIA_LABEL }]
          }
        }
      : {}),
    createdAt,
    ...(language ? { langs: [language] } : {})
  }

  // Stored here at once, addressed to the actor only, and written to Bluesky
  // by PostBlueskyReplyJob (replyWrite.ts) under the rkey picked here, so a
  // retry of the job never posts it twice.
  const nowMs = Date.parse(createdAt)
  const rkey = deterministicTid(
    nowMs,
    `${actor.id}:${input.idempotency?.key ?? crypto.randomUUID()}`
  )
  const authorId = await ensureOwnBlueskyAuthor(
    database,
    agent.did,
    refused.notSaved
  )
  const parentAt = parent ? parseAtUri(parent.uri) : null
  // The id the quote edge names, as a sync of this post would store it.
  const quotedStatusId =
    quotedPost && quotedAt
      ? blueskyPostId(quotedAt.did, quotedAt.rkey)
      : quotedPost?.status.id
  const statusId = await database.createPendingBlueskyReply({
    post: {
      uri: `at://${agent.did}/${POST_COLLECTION}/${rkey}`,
      cid: '',
      did: agent.did,
      rkey,
      actorId: authorId,
      // A quote keeps the link to the quoted post, as a synced one does: the
      // quote card hides it, and a client without quotes shows it.
      text:
        blueskyPostToHtml(text, facets) +
        (quotedStatusId ? quotedPostLinkParagraph(quotedStatusId) : ''),
      createdAt: nowMs,
      ...(parentPost
        ? {
            replyToStatusId: parentAt
              ? blueskyPostId(parentAt.did, parentAt.rkey)
              : parentPost.status.id
          }
        : {}),
      // Shown from this server, as a cross-posted post's are, and linked to
      // their media rows so deleting one the reply uses is refused.
      attachments: images.map((image) => ({
        mediaId: image.id,
        url: image.url,
        thumbnailUrl: image.posterUrl ?? null,
        mediaType: image.mediaType,
        ...(image.width ? { width: image.width } : {}),
        ...(image.height ? { height: image.height } : {}),
        ...(image.name ? { description: image.name } : {})
      })),
      ...(isSensitive ? { sensitive: true } : {}),
      labels: []
    },
    write: {
      actorId: actor.id,
      // The post a failure notification opens: the one replied to, else the
      // one quoted.
      parentStatusId: (parentPost ?? quotedPost)?.status.id ?? '',
      record: JSON.stringify(record),
      text
    },
    ...(quotedStatusId ? { quotedStatusId } : {}),
    ...(input.idempotency
      ? {
          idempotency: {
            actorId: actor.id,
            key: input.idempotency.key,
            contentHash: input.idempotency.contentHash
          }
        }
      : {})
  })
  if (!statusId) throw new BlueskyActionError(refused.notSaved)
  return { stored: true, statusId, created: true }
}

// The linked account's own actor row, which the stored reply is attributed
// to; stored from the AppView when this server has not seen the account yet.
const ensureOwnBlueskyAuthor = async (
  database: Database,
  did: string,
  notSaved: string
): Promise<string> => {
  const actorId = blueskyActorId(did)
  if (await database.getActorFromId({ id: actorId })) return actorId
  const [profile] = await getPublicProfiles([did])
  const stored = profile ? await storeBlueskyAuthor(database, profile) : null
  if (stored !== actorId) throw new BlueskyActionError(notSaved)
  return actorId
}

/**
 * Stores a reply to (or a quote of) a stored Bluesky post, addressed to the
 * actor only, and queues its write to the actor's linked PDS (replyWrite.ts). Every check that
 * can refuse it up front runs here. `{ stored: false }` only answers an
 * Idempotency-Key recorded before replies were queued, for a reply that was
 * posted but never stored here.
 */
export const replyToBlueskyPost = async (
  database: Database,
  actor: Actor,
  input: ReplyToBlueskyPostInput
): Promise<ReplyToBlueskyPostResult> => {
  // A media id sent twice, in any spelling of it, is one image, as on any
  // other post.
  const mediaIds = input.mediaIds && [
    ...new Set(input.mediaIds.map(toCanonicalMediaId))
  ]
  const result = await withReplyLock(database, actor, () =>
    writeReply(database, actor, { ...input, mediaIds })
  )
  // Queued once the lock is released: a queue that runs jobs inline (no queue
  // configured) runs the write here, and the job takes the same lock. A replay
  // queues nothing; the sweep requeues a write that never moved.
  if (!result.stored) return result
  if (result.created) await enqueueBlueskyReplyWrite(result.statusId)
  return { stored: true, statusId: result.statusId }
}

const removeOwnPost = async (
  database: Database,
  actor: Actor,
  statusId: string
): Promise<void> => {
  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status || !isBlueskyStatus(status)) {
    throw new BlueskyActionError('Record not found', 404)
  }

  const agent = await requireAgent(database, actor, NOT_LINKED_DELETE)
  const ownActorId = blueskyActorId(agent.did)
  if (status.actorId !== ownActorId) {
    throw new BlueskyActionError('You can only delete your own Bluesky posts.')
  }

  const record = await database.getBlueskyRecordByStatusId({ statusId })
  const parsed = record ? parseAtUri(record.uri) : null
  if (
    !record ||
    !parsed ||
    parsed.did !== agent.did ||
    parsed.collection !== POST_COLLECTION
  ) {
    throw new BlueskyActionError('Record not found', 404)
  }

  try {
    await agent.post('com.atproto.repo.deleteRecord', {
      repo: parsed.did,
      collection: parsed.collection,
      rkey: parsed.rkey
    })
  } catch (error) {
    // Already deleted on Bluesky (from another app): only the local row is left.
    if (
      !(error instanceof BlueskyRequestError) ||
      error.error !== 'RecordNotFound'
    ) {
      throw error
    }
  }

  const link = await database.getBlueskyAccount({ actorId: actor.id })
  if (!link) throw new BlueskyActionError(NOT_LINKED_DELETE)
  if (link.did !== agent.did) throw new BlueskySessionChangedError()

  // Tombstoned, so a stale AppView answer cannot store it again.
  await database.deleteBlueskyNativeCopy({ uri: record.uri })
  // The copy of a fediverse post: that post no longer has a copy, so its
  // cross-post row must not keep saying "posted" with a dead link.
  const crosspost = await database.getBlueskyCrosspostByUri({
    uri: record.uri
  })
  if (crosspost?.actorId === actor.id) {
    await database.deleteBlueskyCrosspost({ statusId: crosspost.statusId })
  }
}

/**
 * Deletes the actor's own Bluesky post on their PDS (tolerating RecordNotFound)
 * and removes the local status row without queueing any ActivityPub Delete.
 */
export const deleteOwnBlueskyPost = async (
  database: Database,
  actor: Actor,
  statusId: string
): Promise<void> =>
  withReplyLock(database, actor, () => removeOwnPost(database, actor, statusId))
