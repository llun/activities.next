// Cross-posting a local public post to the author's linked Bluesky account.
// The record is written to the user's PDS; the text, facets, images and link
// card are built from the local status only. A cross-post is claimed once
// (bluesky_crossposts) and its uri is recorded before anything after
// createRecord can throw, so a retry never posts it twice.
import { STALE_CROSSPOST_MS } from '@/lib/database/domains/bluesky/queries'
import type { BlueskyCrosspost } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { CROSSPOST_BLUESKY_JOB_NAME } from '@/lib/jobs/names'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import { resolveStatusPreviewUrl } from '@/lib/services/link-previews/resolveStatusPreviewUrl'
import { syncStatusLinkPreview } from '@/lib/services/link-previews/syncStatusLinkPreview'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import { getQueue } from '@/lib/services/queue'
import { getEffectiveQuoteApprovalPolicy } from '@/lib/services/quotes/quotePolicy'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import type { Actor } from '@/lib/types/domain/actor'
import { isFitnessAttachment } from '@/lib/types/domain/attachment'
import {
  type Status,
  type StatusNote,
  type StatusPoll,
  StatusType,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { BLUESKY_MAX_POST_IMAGES } from '@/lib/utils/blueskyText'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { safeImageFetch } from '@/lib/utils/safeImageDownload'
import { readResponseArrayBufferWithLimit } from '@/lib/utils/streamLimit'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { BlueskyActionError } from './actionErrors'
import {
  type BlueskyAgent,
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionChangedError,
  BlueskySessionEndedError,
  BlueskyUnexpectedAnswerError,
  getBlueskyAgent
} from './agent'
import { getPublicPosts } from './appview'
import { createBlueskyLock } from './client'
import {
  BLUESKY_MAX_POST_IMAGE_BYTES,
  BlueskyImageFormatError,
  BlueskyImageTooLargeError,
  buildCrosspostText,
  fitImageForBluesky,
  markdownToBlueskyPlainText,
  pollHtmlToBlueskyPlainText
} from './crosspostText'
import {
  type FediverseMention,
  prepareFediverseMentions,
  resolveFediverseMentions
} from './fediverseMentions'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import {
  createOrRecoverPostRecord,
  isRetryableBlueskyWriteError
} from './postRecord'
import { writeNewCopyPostgate } from './postgate'
import {
  isOwnBlueskyPostRecord,
  optionalString,
  parseAtUri,
  parseBlueskyPostView
} from './records'
import { buildBlueskyFacets, normalizeBlueskyMentions } from './richText'
import { getStatsCardContent } from './statsCard'
import { renderStatsCard } from './statsCardImage'
import { deterministicTid } from './tid'
import {
  isBlueskyQuoteDisabled,
  readBlueskyViewerPosts
} from './viewerModeration'

const POST_COLLECTION = 'app.bsky.feed.post'
// BCP-47 language tag: 2–3 letter primary subtag with optional
// hyphen-separated alphanumeric subtags (1–8 chars each).
const BCP47_LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/
const MAX_LANGUAGE_LENGTH = 64
// Up to this many images go as an `app.bsky.embed.images` embed, which every
// Bluesky app shows; more go as an `app.bsky.embed.gallery`, up to
// MAX_CROSSPOST_GALLERY_ITEMS (Bluesky's apps take 10, its lexicon 20).
export const MAX_CROSSPOST_IMAGES = 4
export const MAX_CROSSPOST_GALLERY_ITEMS = BLUESKY_MAX_POST_IMAGES
// A post that quotes another embeds it; with images or a link card beside it,
// they go under `media`.
export const QUOTE_EMBED_TYPE = 'app.bsky.embed.record'
export const QUOTE_WITH_MEDIA_EMBED_TYPE = 'app.bsky.embed.recordWithMedia'

/** A record's media embed: its own embed, or a quote's `media`. */
export const embedMedia = (embed: unknown): Record<string, unknown> | null => {
  if (!isRecord(embed)) return null
  return embed.$type === QUOTE_WITH_MEDIA_EMBED_TYPE && isRecord(embed.media)
    ? embed.media
    : embed
}
// The self-label a sensitive post's images carry on Bluesky.
export const GRAPHIC_MEDIA_LABEL = 'graphic-media'
const LINK_PREVIEW_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export const normalizeBlueskyLanguage = (
  language: string | null | undefined
): string | null => {
  const normalized = language?.trim().replace(/_/g, '-')
  if (!normalized || normalized.length > MAX_LANGUAGE_LENGTH) return null
  return BCP47_LANGUAGE_PATTERN.test(normalized) ? normalized : null
}

export const BLUESKY_CROSSPOST_LOCK_PREFIX = 'bluesky-crosspost:'
export const BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE =
  'Link a Bluesky account in Settings › Other networks to cross-post.'
export const BLUESKY_CROSSPOST_FAILED_MESSAGE =
  'Bluesky did not accept the post.'
export const BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE =
  'Bluesky gave an unexpected answer.'
export const BLUESKY_CROSSPOST_IMAGE_TOO_LARGE_MESSAGE =
  'An image is too large for Bluesky.'
export const BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE =
  'An image is not a format Bluesky accepts.'
export const BLUESKY_CROSSPOST_QUEUE_FAILED_MESSAGE =
  'Could not queue the Bluesky post.'
export const BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE =
  'Bluesky ended this session.'
export const BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE =
  'The parent post is not ready on Bluesky yet. Try again.'
export const BLUESKY_CROSSPOST_QUOTED_NOT_READY_MESSAGE =
  'The quoted post is not ready on Bluesky yet. Try again.'
export const BLUESKY_CROSSPOST_COLLISION_MESSAGE =
  'A different post already exists at this Bluesky record key.'
export const BLUESKY_CROSSPOST_ACCOUNT_CHANGED_MESSAGE =
  'The Bluesky account changed; this post was not cross-posted.'

type StrongRef = { uri: string; cid: string }

export type PostStatus = StatusNote | StatusPoll

// A row can be attempted while it is 'pending', or when a prior 'posting'
// attempt went stale (older than STALE_CROSSPOST_MS, e.g. worker crashed).
const isCrosspostAttemptable = (row: BlueskyCrosspost): boolean =>
  row.state === 'pending' ||
  (row.state === 'posting' && row.updatedAt < Date.now() - STALE_CROSSPOST_MS)

// A boost is never cross-posted: only the author's own public Note or Poll.
export const isCrosspostableStatus = (status: Status): status is PostStatus =>
  status.type !== StatusType.enum.Announce &&
  status.isLocalActor &&
  !isBlueskyStatus(status) &&
  getStatusVisibility(status) === 'public'

// The actor may no longer act: suspended, disabled, unconfirmed or deleting.
export const isActorUsable = (actor: Actor): boolean =>
  !isActorModerationBlocked(actor) &&
  !isActorConfirmationPending(actor) &&
  !actor.deletionStatus

export const isCrosspostImage = (
  attachment: PostStatus['attachments'][number]
) => {
  if (isFitnessAttachment(attachment)) return false
  // A fitness route map is a GPS trace, never a photo for Bluesky.
  if (attachment.isRouteMap) return false
  if (attachment.playbackType === 'gifv') return false
  return attachment.mediaType.toLowerCase().startsWith('image/')
}

const readReplyRoot = async (parent: StrongRef): Promise<StrongRef | null> => {
  const views = await getPublicPosts([parent.uri])
  for (const value of views) {
    const parsed = parseBlueskyPostView(value)
    if (!parsed || parsed.uri !== parent.uri) continue
    const reply = parsed.record.reply
    if (!isRecord(reply) || !isRecord(reply.root)) return null
    const uri = optionalString(reply.root.uri)
    const cid = optionalString(reply.root.cid)
    if (!uri || !cid) return null
    if (parseAtUri(uri)?.collection !== POST_COLLECTION) return null
    return { uri, cid }
  }
  return null
}

// The reply refs of a cross-posted reply, `'retry'` while the parent's own
// cross-post is still pending or its thread root is not indexed on Bluesky
// yet, or null when the reply must not be cross-posted (its parent is not the
// author's own cross-posted post).
const resolveReplyRefs = async (
  database: Database,
  status: PostStatus
): Promise<{ root: StrongRef; parent: StrongRef } | 'retry' | null> => {
  if (!status.reply) return null
  const parent = await database.getStatus({
    statusId: status.reply,
    withReplies: false
  })
  if (
    !parent ||
    parent.type === StatusType.enum.Announce ||
    parent.actorId !== status.actorId
  ) {
    return null
  }
  const parentCrosspost = await database.getBlueskyCrosspost({
    statusId: parent.id
  })
  if (!parentCrosspost) return null
  if (
    parentCrosspost.state === 'pending' ||
    parentCrosspost.state === 'posting'
  ) {
    return 'retry'
  }
  if (
    parentCrosspost.state !== 'posted' ||
    !parentCrosspost.uri ||
    !parentCrosspost.cid
  ) {
    return null
  }
  const parentRef: StrongRef = {
    uri: parentCrosspost.uri,
    cid: parentCrosspost.cid
  }
  // A direct reply to a top-level local post uses that parent as the thread
  // root without asking the AppView; only a reply to a reply needs the root
  // from Bluesky, and if AppView has not indexed it yet we retry later instead
  // of posting a broken thread.
  if (!parent.reply) {
    return { root: parentRef, parent: parentRef }
  }
  const root = await readReplyRoot(parentRef)
  if (!root) return 'retry'
  return { root, parent: parentRef }
}

// The strong ref of the quoted post's own Bluesky copy, which the copy of a
// quote embeds as a real quote; `'retry'` while that copy is still being
// posted; null when the copy links the quoted post instead (no accepted quote,
// a content warning, a quoted post that is not public or that not everyone
// may quote, which its copy's postgate also says, or one with no posted
// copy).
const resolveQuoteRef = async (
  database: Database,
  status: PostStatus
): Promise<StrongRef | 'retry' | null> => {
  if (status.quote?.state !== 'accepted') return null
  if (status.summary?.trim()) return null
  const quoted = await database.getStatus({
    statusId: status.quote.quotedStatusId,
    withReplies: false
  })
  if (
    !quoted ||
    quoted.type === StatusType.enum.Announce ||
    isBlueskyStatus(quoted) ||
    !isStatusPubliclyReadable(quoted) ||
    getEffectiveQuoteApprovalPolicy(quoted) !== 'public'
  ) {
    return null
  }
  const copy = await database.getBlueskyCrosspost({ statusId: quoted.id })
  if (!copy) return null
  if (copy.state === 'pending' || copy.state === 'posting') return 'retry'
  if (copy.state !== 'posted' || !copy.uri || !copy.cid) return null
  if (parseAtUri(copy.uri)?.collection !== POST_COLLECTION) return null
  return { uri: copy.uri, cid: copy.cid }
}

// Whether the agent's account may quote the post at `ref`: `'yes'` when Bluesky
// shows it to the account, `'no'` when a postgate refuses quotes, `'unknown'`
// when the read fails or Bluesky does not show it (not indexed yet, say). A
// session Bluesky ended, or a hosted account that is off, is thrown instead,
// so the cross-post fails with its reason rather than waiting for it.
const canQuoteOnBluesky = async (
  agent: BlueskyAgent,
  ref: StrongRef
): Promise<'yes' | 'no' | 'unknown'> => {
  const ended: { error?: BlueskySessionEndedError } = {}
  const watched: BlueskyAgent = {
    did: agent.did,
    pdsUrl: agent.pdsUrl,
    get: async (nsid, params) => {
      try {
        return await agent.get(nsid, params)
      } catch (error) {
        if (error instanceof BlueskySessionEndedError) ended.error = error
        throw error
      }
    },
    post: (nsid, body) => agent.post(nsid, body),
    uploadBlob: (bytes, mimeType) => agent.uploadBlob(bytes, mimeType)
  }
  const views = await readBlueskyViewerPosts(watched, [ref.uri])
  if (ended.error) throw ended.error
  const view = views?.get(ref.uri)
  if (!view) return 'unknown'
  return isBlueskyQuoteDisabled(view) ? 'no' : 'yes'
}

export type CrosspostImage = {
  image: unknown
  alt: string
  aspectRatio: { width: number; height: number }
}

// Uploads one of `actor`'s own stored images (its media row's original file)
// to the agent's PDS, fitted to Bluesky's limits. Null when the media row is
// not the actor's, is still uploading or its file cannot be read.
export const uploadImage = async (
  database: Database,
  agent: BlueskyAgent,
  actor: Actor,
  attachment: { mediaId?: string | null; name?: string | null }
): Promise<CrosspostImage | null> => {
  // The attachment URL is client-supplied, so it is never read: only the media
  // row the status's own actor owns, and only that row's own stored file.
  const mediaId = attachment.mediaId
  const accountId = actor.account?.id
  if (!mediaId || !accountId) return null
  const media = await database.getMediaByIdForAccount({ mediaId, accountId })
  if (!media || media.actorId !== actor.id) return null
  // A presigned upload's bytes are the client's until completion verified them.
  if (media.original.metaData.upload?.state === 'pending') return null
  const stored = await readStoredImage(database, media.original.path)
  if (!stored) return null
  const fitted = await fitImageForBluesky(
    stored.buffer,
    BLUESKY_MAX_POST_IMAGE_BYTES
  )
  const blob = await agent.uploadBlob(fitted.bytes, fitted.mimeType)
  return {
    image: blob,
    alt: attachment.name ?? '',
    aspectRatio: { width: fitted.width, height: fitted.height }
  }
}

/**
 * The stats card for an activity post (statsCard.ts), uploaded to the agent's
 * PDS, or null when the post's activity gets none or the card could not be
 * drawn or was refused: the copy then goes without it, as it did before
 * cards. A transient upload failure or an ended session is thrown.
 */
const uploadStatsCard = async (
  agent: BlueskyAgent,
  actor: Actor,
  status: PostStatus
): Promise<CrosspostImage | null> => {
  try {
    const content = getStatsCardContent({
      fitness: status.fitness,
      text: status.text,
      createdAt: status.createdAt,
      domain: actor.domain
    })
    if (!content) return null
    const card = await renderStatsCard(content)
    const fitted = await fitImageForBluesky(
      card.png,
      BLUESKY_MAX_POST_IMAGE_BYTES
    )
    const blob = await agent.uploadBlob(fitted.bytes, fitted.mimeType)
    return {
      image: blob,
      alt: card.alt,
      aspectRatio: { width: fitted.width, height: fitted.height }
    }
  } catch (error) {
    // A blip (a 5xx, 429 or timeout) or an ended or changed session fails the
    // whole copy, as a photo's upload does, so the job's retry brings the card
    // back. Anything else (a card that cannot be drawn, a refused upload) is
    // logged as an error, so a broken card (missing fonts) shows in error
    // reporting, and the copy goes without it.
    if (
      isRetryableBlueskyWriteError(error) ||
      error instanceof BlueskySessionEndedError ||
      error instanceof BlueskySessionChangedError
    ) {
      throw error
    }
    logger.error({
      message: 'Could not add the stats card to a Bluesky copy',
      statusId: status.id,
      err: toLoggableError(error)
    })
    return null
  }
}

const uploadLinkPreviewThumb = async (
  agent: BlueskyAgent,
  imageUrl: string | null | undefined
) => {
  if (!imageUrl) return null
  try {
    const response = await safeImageFetch(imageUrl)
    if (!response?.ok) return null
    const bytes = await readResponseArrayBufferWithLimit(
      response,
      LINK_PREVIEW_IMAGE_MAX_BYTES,
      'Link preview image'
    )
    // The bytes are sniffed, so a wrong Content-Type cannot mislabel them.
    const fitted = await fitImageForBluesky(Buffer.from(bytes))
    return await agent.uploadBlob(fitted.bytes, fitted.mimeType)
  } catch (error) {
    logger.warn({
      message: 'Could not attach a link preview image to a Bluesky cross-post',
      err: toLoggableError(error)
    })
    return null
  }
}

// createNote runs syncStatusLinkPreview after publishCreatedStatus so
// federation never waits on a third-party fetch; under NoQueue or an async
// queue race (or idempotent recovery) the cross-post runs first. Resolve and
// link the card before taking the per-actor cross-post lock so slow remote
// fetches never hold the lock; failures stay local and simply omit the card.
const ensureCrosspostLinkPreview = async (
  database: Database,
  status: PostStatus
): Promise<void> => {
  if (
    status.linkPreview ||
    status.type !== StatusType.enum.Note ||
    Boolean(status.summary?.trim()) ||
    status.attachments.some(isCrosspostImage)
  ) {
    return
  }
  try {
    const previewUrl = await resolveStatusPreviewUrl({ database, status })
    if (previewUrl) {
      await syncStatusLinkPreview({ database, status })
    }
  } catch (error) {
    logger.warn({
      message: 'Could not resolve link preview for a Bluesky cross-post',
      statusId: status.id,
      err: toLoggableError(error)
    })
  }
}

// The accounts the post mentions, resolved to their Bluesky identity where one
// is provable. A failure drops that mention's facet, never the cross-post.
const resolveStatusMentions = async (
  database: Database,
  actor: Actor,
  status: PostStatus
): Promise<FediverseMention[]> =>
  resolveFediverseMentions(
    database,
    actor,
    status.tags
      .filter((tag) => tag.type === 'mention' && tag.value)
      .map((tag) => ({ name: tag.name, actorId: tag.value }))
  )

/**
 * The copy's text, facets and language, read from the status alone: the
 * cross-post's and an edit's (postEdit.ts), which uploads nothing.
 * `hasDroppedMedia` (media the copy could not carry) makes the text link back
 * here; `isReply` drops the leading mention of the parent's author.
 */
export const buildCrosspostTextFields = async (
  database: Database,
  actor: Actor,
  status: PostStatus,
  {
    isReply,
    hasDroppedMedia,
    quoteEmbedded = false
  }: {
    isReply: boolean
    hasDroppedMedia: boolean
    // The copy embeds the quoted post's own copy, so its text does not link it.
    quoteEmbedded?: boolean
  }
): Promise<{ text: string; facets?: unknown[]; langs?: string[] }> => {
  const fullUrl = status.url
  const summary = status.summary?.trim()
  const hasContentWarning = Boolean(summary)

  // Quoting a Bluesky post is refused when the quote is created, so a quote
  // here is always of a fediverse post: append its URL only when the quote is
  // accepted and the quoted status exists and is publicly readable, and the
  // copy does not embed the quoted post's own copy instead.
  let fediverseQuoteUrl: string | null = null
  if (status.quote?.state === 'accepted' && !quoteEmbedded) {
    const quotedStatus = await database.getStatus({
      statusId: status.quote.quotedStatusId,
      withReplies: false
    })
    if (
      quotedStatus &&
      quotedStatus.type !== StatusType.enum.Announce &&
      isStatusPubliclyReadable(quotedStatus)
    ) {
      fediverseQuoteUrl =
        quotedStatus.url || status.quote.quotedStatusUrl || null
    }
  }

  const isPoll = status.type === StatusType.enum.Poll
  // A content warning is all the copy says; the text and media stay here.
  // A poll stores rendered HTML (convertMarkdownText) and links to where it
  // can be voted on; a note stores Markdown.
  let body = hasContentWarning
    ? (summary ?? '')
    : isPoll
      ? pollHtmlToBlueskyPlainText(status.text)
      : markdownToBlueskyPlainText(status.text)
  if (!hasContentWarning && fediverseQuoteUrl) {
    body = `${body}\n\n${fediverseQuoteUrl}`
  }
  // The fediverse copy addresses the parent's author with leading mentions; the
  // Bluesky copy is already a reply to them, so they are dropped from it.
  const prepared = prepareFediverseMentions(
    normalizeBlueskyMentions(body),
    await resolveStatusMentions(database, actor, status),
    isReply ? { dropLeadingSelfIds: new Set([actor.id]) } : {}
  )
  const { text: cutText } = buildCrosspostText({
    text: prepared.text,
    fullUrl: isPoll && !hasContentWarning ? `Vote here: ${fullUrl}` : fullUrl,
    forceLink: hasContentWarning || isPoll || hasDroppedMedia
  })
  // An empty body (an image-only post) leaves the link's blank lines in front.
  const text = cutText.trim()
  const facets = await buildBlueskyFacets(text, prepared)
  const language = normalizeBlueskyLanguage(status.language)
  return {
    text,
    ...(facets.length > 0 ? { facets } : {}),
    ...(language ? { langs: [language] } : {})
  }
}

/**
 * The media embed for `images`: an images embed for up to
 * MAX_CROSSPOST_IMAGES, a gallery for more. Shared by cross-posts and replies.
 */
export const buildImagesEmbed = (
  images: CrosspostImage[]
): Record<string, unknown> =>
  images.length > MAX_CROSSPOST_IMAGES
    ? {
        $type: 'app.bsky.embed.gallery',
        items: images.map((image) => ({
          $type: 'app.bsky.embed.gallery#image',
          ...image
        }))
      }
    : { $type: 'app.bsky.embed.images', images }

/**
 * Uploads the status's own images (at most MAX_CROSSPOST_GALLERY_ITEMS) to
 * the agent's PDS, in order. `hasDroppedMedia` says some media could not go:
 * more images, other media, or an image that could not be read.
 */
export const uploadCrosspostImages = async (
  database: Database,
  agent: BlueskyAgent,
  actor: Actor,
  attachments: PostStatus['attachments']
): Promise<{
  images: CrosspostImage[]
  // The uploaded images among the post's first four: what a copy of four
  // images carries. Never filled from later images when an early one failed,
  // so an edit can pair alt texts with the post's first images by position.
  firstImages: CrosspostImage[]
  hasDroppedMedia: boolean
}> => {
  const imageAttachments = attachments.filter(isCrosspostImage)
  let hasDroppedMedia =
    imageAttachments.length > MAX_CROSSPOST_GALLERY_ITEMS ||
    attachments.length > imageAttachments.length
  const images: CrosspostImage[] = []
  const firstImages: CrosspostImage[] = []
  for (const [index, attachment] of imageAttachments
    .slice(0, MAX_CROSSPOST_GALLERY_ITEMS)
    .entries()) {
    const uploaded = await uploadImage(database, agent, actor, attachment)
    if (!uploaded) {
      hasDroppedMedia = true
      continue
    }
    images.push(uploaded)
    if (index < MAX_CROSSPOST_IMAGES) firstImages.push(uploaded)
  }
  // Few enough for an images embed: only the post's first four may go, so an
  // edit pairs their alt texts by position (an image that could not be read
  // must not let a fifth take its place).
  if (images.length <= MAX_CROSSPOST_IMAGES) {
    return { images: firstImages, firstImages, hasDroppedMedia }
  }
  return { images, firstImages, hasDroppedMedia }
}

const assembleRecord = async (
  database: Database,
  agent: BlueskyAgent,
  actor: Actor,
  status: PostStatus,
  replyRefs: { root: StrongRef; parent: StrongRef } | null,
  quoteRef: StrongRef | null,
  images: CrosspostImage[],
  hasDroppedMedia: boolean,
  // Whether `images` ends with the activity's stats card.
  hasStatsCard = false
): Promise<Record<string, unknown>> => {
  const hasContentWarning = Boolean(status.summary?.trim())
  const textFields = await buildCrosspostTextFields(database, actor, status, {
    isReply: Boolean(replyRefs),
    hasDroppedMedia,
    quoteEmbedded: Boolean(quoteRef)
  })

  // A content warning is all the copy says; the text and media stay here, and
  // a content-warning post never carries an embed. A poll links to where it can
  // be voted on.
  let embed: Record<string, unknown> | undefined
  if (images.length > 0) {
    embed = buildImagesEmbed(images)
  } else if (!hasContentWarning) {
    const preview = status.linkPreview
    if (preview?.title) {
      const thumb = await uploadLinkPreviewThumb(agent, preview.imageUrl)
      embed = {
        $type: 'app.bsky.embed.external',
        external: {
          uri: preview.url,
          title: preview.title,
          description: preview.description ?? '',
          ...(thumb ? { thumb } : {})
        }
      }
    }
  }

  // A quote embeds the quoted post's copy, with the images or link card
  // beside it as its media.
  if (quoteRef) {
    const record = { $type: QUOTE_EMBED_TYPE, record: quoteRef }
    embed = embed
      ? { $type: QUOTE_WITH_MEDIA_EMBED_TYPE, record, media: embed }
      : record
  }

  // The label is for the post's own photos, never a stats card alone.
  const photoCount = images.length - (hasStatsCard ? 1 : 0)
  const labels =
    status.sensitive && photoCount > 0
      ? {
          $type: 'com.atproto.label.defs#selfLabels',
          values: [{ val: GRAPHIC_MEDIA_LABEL }]
        }
      : undefined

  return {
    $type: POST_COLLECTION,
    text: textFields.text,
    ...(textFields.facets ? { facets: textFields.facets } : {}),
    ...(replyRefs ? { reply: replyRefs } : {}),
    ...(embed ? { embed } : {}),
    ...(labels ? { labels } : {}),
    createdAt: new Date(status.createdAt).toISOString(),
    ...(textFields.langs ? { langs: textFields.langs } : {})
  }
}

/**
 * The copy's record, and for a gallery the record to write instead when the
 * PDS refuses it (an older PDS may not know `app.bsky.embed.gallery`): its
 * first MAX_CROSSPOST_IMAGES images as an images embed, linking back here
 * for the rest.
 */
const buildRecord = async (
  database: Database,
  agent: BlueskyAgent,
  actor: Actor,
  status: PostStatus,
  replyRefs: { root: StrongRef; parent: StrongRef } | null,
  quoteRef: StrongRef | null
): Promise<{
  record: Record<string, unknown>
  fallback: (() => Promise<Record<string, unknown>>) | null
}> => {
  const hasContentWarning = Boolean(status.summary?.trim())
  const {
    images: photos,
    firstImages,
    hasDroppedMedia
  } = hasContentWarning
    ? {
        images: [],
        firstImages: [],
        hasDroppedMedia: status.attachments.length > 0
      }
    : await uploadCrosspostImages(database, agent, actor, status.attachments)
  // An activity's stats card goes last, while the copy has room for it: the
  // only image of a post with no photos, else after them. A refused gallery
  // falls back to the first four photos alone.
  const card =
    hasContentWarning || photos.length >= MAX_CROSSPOST_GALLERY_ITEMS
      ? null
      : await uploadStatsCard(agent, actor, status)
  const images = card ? [...photos, card] : photos
  const record = await assembleRecord(
    database,
    agent,
    actor,
    status,
    replyRefs,
    quoteRef,
    images,
    hasDroppedMedia,
    Boolean(card)
  )
  const fallback =
    images.length > MAX_CROSSPOST_IMAGES
      ? () =>
          assembleRecord(
            database,
            agent,
            actor,
            status,
            replyRefs,
            quoteRef,
            firstImages,
            // Links back only when photos are left out: four photos and the
            // card fall back to the four photos, all the post's own.
            hasDroppedMedia || photos.length > MAX_CROSSPOST_IMAGES
          )
      : null
  return { record, fallback }
}

// A PDS that does not know an embed refuses the record with a 400 (a
// duplicate rkey is handled by createOrRecoverPostRecord before this).
const isRecordRefusal = (error: unknown): boolean =>
  error instanceof BlueskyRequestError && error.status === 400

// A reply whose parent cross-post is still pending: the queue must run it again
// once the parent has posted.
class BlueskyCrosspostRetryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlueskyCrosspostRetryError'
  }
}

// A different Bluesky record already occupies this status's deterministic rkey:
// never adopt it, never delete it, and do not retry.
class BlueskyCrosspostCollisionError extends Error {
  constructor(message = BLUESKY_CROSSPOST_COLLISION_MESSAGE) {
    super(message)
    this.name = 'BlueskyCrosspostCollisionError'
  }
}

// Only a transient failure is worth another attempt: a 5xx/429 from the PDS, a
// transport failure or timeout, the lock timeout, or a reply waiting on its
// parent. Everything else (a refused request, a decode or format error, an
// unexpected answer, an ended session) is permanent, so the row is marked
// failed and the owner's Retry is the way to try again.
const isRetryableCrosspostError = (error: unknown): boolean =>
  error instanceof BlueskyCrosspostRetryError ||
  isRetryableBlueskyWriteError(error)

const failureMessage = (error: unknown): string => {
  if (error instanceof BlueskyHostedAccountInactiveError) return error.message
  if (error instanceof BlueskySessionEndedError) {
    return BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE
  }
  if (error instanceof BlueskyImageTooLargeError) {
    return BLUESKY_CROSSPOST_IMAGE_TOO_LARGE_MESSAGE
  }
  if (error instanceof BlueskyImageFormatError) {
    return BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE
  }
  if (error instanceof BlueskyUnexpectedAnswerError) {
    return BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
  }
  if (error instanceof BlueskyCrosspostRetryError) return error.message
  if (error instanceof BlueskyCrosspostCollisionError) return error.message
  if (error instanceof BlueskyActionError) return error.message
  return BLUESKY_CROSSPOST_FAILED_MESSAGE
}

// Best effort: removes a record this server created but could not keep (the
// post was deleted while the record was being written). Returns whether the
// record is gone.
const deleteCrosspostRecord = async (agent: BlueskyAgent, uri: string) => {
  const parsed = parseAtUri(uri)
  if (parsed?.did !== agent.did || parsed.collection !== POST_COLLECTION) {
    return false
  }
  try {
    await agent.post('com.atproto.repo.deleteRecord', {
      repo: parsed.did,
      collection: parsed.collection,
      rkey: parsed.rkey
    })
    return true
  } catch (error) {
    if (
      error instanceof BlueskyRequestError &&
      error.error === 'RecordNotFound'
    ) {
      return true
    }
    logger.warn({
      message: 'Could not delete a Bluesky cross-post copy',
      uri,
      err: toLoggableError(error)
    })
    return false
  }
}

const deleteUnownedCrosspostRecord = async (
  database: Database,
  agent: BlueskyAgent,
  statusId: string,
  uri: string,
  expectedCreatedAt?: string
) => {
  try {
    const [ownedByRow, statusRow] = await Promise.all([
      database.getBlueskyCrosspostByUri({ uri }),
      database.getBlueskyCrosspost({ statusId })
    ])
    if (ownedByRow || statusRow) return
  } catch (lookupError) {
    logger.warn({
      message:
        'Could not check ownership before deleting an unrecorded Bluesky cross-post',
      statusId,
      uri,
      err: toLoggableError(lookupError)
    })
    return
  }

  // A deterministic rkey can already hold a foreign record, and a failed
  // createRecord may or may not have written ours. Only delete once the record
  // reads back as this status's own post; a missing, foreign or unreadable
  // record is left alone.
  if (expectedCreatedAt !== undefined) {
    const at = parseAtUri(uri)
    if (!at || at.did !== agent.did || at.collection !== POST_COLLECTION) return
    let existing: { value?: unknown } | undefined
    try {
      existing = await agent.get<{ value?: unknown }>(
        'com.atproto.repo.getRecord',
        {
          repo: at.did,
          collection: at.collection,
          rkey: at.rkey
        }
      )
    } catch (error) {
      if (
        error instanceof BlueskyRequestError &&
        (error.error === 'RecordNotFound' || error.status === 404)
      ) {
        logger.debug({
          message: 'No Bluesky record to delete for an unrecorded cross-post',
          statusId,
          uri
        })
        return
      }
      logger.warn({
        message:
          'Could not verify an unrecorded Bluesky cross-post before deleting it',
        statusId,
        uri,
        err: toLoggableError(error)
      })
      return
    }
    if (!isOwnBlueskyPostRecord(existing?.value, expectedCreatedAt)) {
      logger.warn({
        message:
          'Skipped deleting a Bluesky record that is not this status cross-post',
        statusId,
        uri
      })
      return
    }
  }

  if (!(await deleteCrosspostRecord(agent, uri))) return
  // A sync may have stored the copy meanwhile; its post is gone.
  try {
    await database.deleteBlueskyNativeCopy({ uri })
  } catch (error) {
    logger.warn({
      message: 'Could not remove the local copy of an unrecorded cross-post',
      statusId,
      uri,
      err: toLoggableError(error)
    })
  }
}

/**
 * Posts a claimed local status to the author's linked Bluesky account. A no-op
 * unless the status is a public local Note/Poll with a pending cross-post row
 * and a linked account. A reply is cross-posted only under its author's own
 * cross-posted post. Failures that cannot succeed on a retry mark the row
 * failed; transient ones are rethrown so the queue retries.
 */
export const crosspostStatus = async (
  database: Database,
  statusId: string
): Promise<void> => {
  const row = await database.getBlueskyCrosspost({ statusId })
  if (!row || !isCrosspostAttemptable(row)) return
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status || !isCrosspostableStatus(status)) {
    // Made non-public (or gone) before the job ran: drop only if pending or a
    // stale posting row (never a fresh concurrent attempt or posted row).
    await database.deleteBlueskyCrosspostIfAttemptable({ statusId })
    return
  }

  const account = await database.getBlueskyAccount({ actorId: status.actorId })
  if (!account) {
    await database.markBlueskyCrosspostFailedIfAttemptable({
      statusId,
      error: BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE
    })
    return
  }
  if (!(await isBlueskyAllowed(database))) {
    await database.markBlueskyCrosspostFailedIfAttemptable({
      statusId,
      error: BLUESKY_NOT_ALLOWED_MESSAGE
    })
    return
  }
  const actor = await database.getActorFromId({ id: status.actorId })
  if (!actor) {
    await database.markBlueskyCrosspostFailedIfAttemptable({
      statusId,
      error: BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE
    })
    return
  }

  if (isActorUsable(actor)) {
    await ensureCrosspostLinkPreview(database, status)
  }

  const state: {
    attemptId: string | null
    createAttempt: {
      agent: BlueskyAgent
      uri: string
      expectedCreatedAt: string
    } | null
    posted: boolean
  } = { attemptId: null, createAttempt: null, posted: false }
  try {
    await createBlueskyLock(database)(
      `${BLUESKY_CROSSPOST_LOCK_PREFIX}${status.actorId}`,
      async () => {
        // Re-check inside the lock: another run may have posted it already or
        // may still be posting it, and the post or the actor may have changed
        // since the job was queued.
        const current = await database.getBlueskyCrosspost({ statusId })
        if (!current || !isCrosspostAttemptable(current)) return

        const currentStatus = await database.getStatus({
          statusId,
          withReplies: false
        })
        const currentActor = await database.getActorFromId({
          id: status.actorId
        })
        if (
          !currentStatus ||
          !isCrosspostableStatus(currentStatus) ||
          !currentActor ||
          !isActorUsable(currentActor)
        ) {
          // No longer crosspostable: drop only if still attemptable (pending
          // or stale posting) and post nothing.
          await database.deleteBlueskyCrosspostIfAttemptable({ statusId })
          return
        }

        const agent = await getBlueskyAgent(database, currentActor)
        if (!agent) {
          await database.markBlueskyCrosspostFailedIfAttemptable({
            statusId,
            error: BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE
          })
          return
        }
        // The row is pinned to the account it was queued for, so it is never
        // posted through another DID the actor linked since. A row written
        // before the DID was recorded takes the current account once, before
        // any upload; a concurrent pin may have set another DID first, so
        // compare the DID the row holds after the write.
        const did =
          current.did ??
          (await database.setBlueskyCrosspostDid({
            statusId,
            did: agent.did
          }))
        if (did !== agent.did) {
          await database.markBlueskyCrosspostFailedIfAttemptable({
            statusId,
            error: BLUESKY_CROSSPOST_ACCOUNT_CHANGED_MESSAGE
          })
          return
        }

        let replyRefs: { root: StrongRef; parent: StrongRef } | null = null
        if (currentStatus.reply) {
          const resolved = await resolveReplyRefs(database, currentStatus)
          if (resolved === 'retry') {
            if (current.updatedAt < Date.now() - STALE_CROSSPOST_MS) {
              await database.markBlueskyCrosspostFailedIfAttemptable({
                statusId,
                error: BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE
              })
              return
            }
            throw new BlueskyCrosspostRetryError(
              BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE
            )
          }
          if (!resolved) {
            await database.deleteBlueskyCrosspostIfAttemptable({ statusId })
            return
          }
          replyRefs = resolved
        }

        // A quote waits for the quoted post's own copy, as a reply waits for
        // its parent's, until Bluesky shows it, then links it instead once it
        // has waited too long (or at once when the queue runs inline and
        // cannot run it again). Bluesky has the last word on whether the copy
        // may be quoted: a postgate this server could not keep in step (one
        // written from an older link, say) still refuses it, and links it at
        // once. A session Bluesky ended fails the copy instead.
        const mayWait =
          !getQueue().runsInline &&
          current.updatedAt >= Date.now() - STALE_CROSSPOST_MS
        const quoted = await resolveQuoteRef(database, currentStatus)
        const allowed =
          quoted && quoted !== 'retry'
            ? await canQuoteOnBluesky(agent, quoted)
            : null
        if ((quoted === 'retry' || allowed === 'unknown') && mayWait) {
          throw new BlueskyCrosspostRetryError(
            BLUESKY_CROSSPOST_QUOTED_NOT_READY_MESSAGE
          )
        }
        const quoteRef =
          quoted && quoted !== 'retry' && allowed === 'yes' ? quoted : null

        // Atomically claim the exclusive posting attempt right before uploading
        // media and creating the record: if the per-actor lock later expires
        // during slow uploads, a second job sees 'posting' and stops instead of
        // calling createRecord twice.
        const claimedAttemptId = await database.beginBlueskyCrosspostAttempt({
          statusId
        })
        if (!claimedAttemptId) {
          return
        }
        state.attemptId = claimedAttemptId

        const { record, fallback } = await buildRecord(
          database,
          agent,
          currentActor,
          currentStatus,
          replyRefs,
          quoteRef
        )
        const rkey = deterministicTid(currentStatus.createdAt, currentStatus.id)
        state.createAttempt = {
          agent,
          uri: `at://${agent.did}/${POST_COLLECTION}/${rkey}`,
          expectedCreatedAt: new Date(currentStatus.createdAt).toISOString()
        }
        const collision = () => new BlueskyCrosspostCollisionError()
        let written: { uri: string; cid: string }
        try {
          written = await createOrRecoverPostRecord(
            agent,
            rkey,
            record,
            collision
          )
        } catch (error) {
          if (!fallback || !isRecordRefusal(error)) throw error
          logger.info({
            message:
              'The PDS refused a Bluesky gallery; cross-posting four images instead',
            statusId,
            err: toLoggableError(error)
          })
          written = await createOrRecoverPostRecord(
            agent,
            rkey,
            await fallback(),
            collision
          )
        }
        const { uri, cid } = written

        // Record the uri before anything else can throw: a retry must never
        // post the same status twice.
        let posted: boolean
        try {
          posted = await database.markBlueskyCrosspostPosted({
            statusId,
            attemptId: claimedAttemptId,
            uri,
            cid
          })
        } catch (error) {
          // Leave the deterministic record in place and mark the row failed
          // (fenced by attemptId) so Retry adopts the existing record; deleting
          // or narrowing the post removes it via its deterministic URI. If the
          // row is already gone, delete the unowned record best-effort.
          logger.warn({
            message: 'Could not record a Bluesky cross-post',
            statusId,
            err: toLoggableError(error)
          })
          const markedFailed = await database.markBlueskyCrosspostFailed({
            statusId,
            attemptId: claimedAttemptId,
            error: BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
          })
          state.attemptId = null
          state.createAttempt = null
          if (!markedFailed) {
            await deleteUnownedCrosspostRecord(database, agent, statusId, uri)
          }
          return
        }

        state.attemptId = null
        state.createAttempt = null
        state.posted = posted

        if (!posted) {
          // Delete only when no cross-post row exists for the status any more
          // (the status was deleted or narrowed) and no row owns the URI.
          await deleteUnownedCrosspostRecord(database, agent, statusId, uri)
        }
      }
    )
  } catch (error) {
    // An inline queue (NoQueue) never retries, so a transient failure there is
    // marked failed too: the owner's Retry is then the way to post it.
    // shortcut: the job runner does not expose the attempt number or the last
    // attempt, so a real queue's final attempt is not detected here. A
    // retryable error releases a 'posting' attempt back to 'pending' with a
    // fresh updatedAt (so active queue retries past 30 min do not look stale)
    // and rethrows for the queue to retry; when the queue dead-letters the job
    // the row stays pending, and once updatedAt is older than
    // STALE_CROSSPOST_MS hydration reports it as failed and the owner's Retry
    // resets it (resetBlueskyCrosspostForRetry).
    const { attemptId, createAttempt } = state
    if (isRetryableCrosspostError(error) && !getQueue().runsInline) {
      if (attemptId) {
        const released = await database.releaseBlueskyCrosspostAttempt({
          statusId,
          attemptId
        })
        if (!released && createAttempt) {
          await deleteUnownedCrosspostRecord(
            database,
            createAttempt.agent,
            statusId,
            createAttempt.uri,
            createAttempt.expectedCreatedAt
          )
        }
      }
      throw error
    }
    logger.warn({
      message: 'Bluesky cross-post failed',
      statusId,
      err: toLoggableError(error)
    })
    if (attemptId) {
      const markedFailed = await database.markBlueskyCrosspostFailed({
        statusId,
        attemptId,
        error: failureMessage(error)
      })
      if (
        !markedFailed &&
        createAttempt &&
        !(error instanceof BlueskyCrosspostCollisionError)
      ) {
        await deleteUnownedCrosspostRecord(
          database,
          createAttempt.agent,
          statusId,
          createAttempt.uri,
          createAttempt.expectedCreatedAt
        )
      }
    } else {
      await database.markBlueskyCrosspostFailedIfAttemptable({
        statusId,
        error: failureMessage(error)
      })
    }
    return
  }
  // Outside the actor's cross-post lock, which the gate does not need.
  if (state.posted) await writeNewCopyPostgate(database, statusId)
}

/**
 * Claims a status for cross-posting and queues the job, when the author is
 * linked, the post is public, and (for a reply) its parent is the author's own
 * cross-posted post. Never throws: a cross-post must not fail the local post.
 */
export const enqueueBlueskyCrosspost = async (
  database: Database,
  { actor, status, wanted }: { actor: Actor; status: Status; wanted?: boolean }
): Promise<void> => {
  if (!isCrosspostableStatus(status) || status.actorId !== actor.id) return
  if (!isActorUsable(actor)) return
  const account = await database.getBlueskyAccount({ actorId: actor.id })
  if (!account) return
  if (!(wanted ?? account.crosspostByDefault)) return
  if (!(await isBlueskyAllowed(database))) return
  if (status.reply) {
    const parent = await database.getStatus({
      statusId: status.reply,
      withReplies: false
    })
    if (!parent || parent.actorId !== actor.id) return
    const parentCrosspost = await database.getBlueskyCrosspost({
      statusId: parent.id
    })
    if (
      !parentCrosspost ||
      (parentCrosspost.state !== 'posted' &&
        parentCrosspost.state !== 'pending' &&
        parentCrosspost.state !== 'posting')
    ) {
      return
    }
  }
  const claimed = await database.claimBlueskyCrosspost({
    statusId: status.id,
    actorId: actor.id,
    did: account.did
  })
  if (!claimed) return
  try {
    await getQueue().publish({
      id: getHashFromString(`${status.id}#bluesky-crosspost`),
      name: CROSSPOST_BLUESKY_JOB_NAME,
      data: { statusId: status.id }
    })
  } catch (error) {
    // The row was claimed but the job never queued: mark it failed so the
    // owner's Retry is offered instead of a row stuck pending forever.
    logger.warn({
      message: 'Could not queue a Bluesky cross-post',
      statusId: status.id,
      err: toLoggableError(error)
    })
    await database
      .markBlueskyCrosspostFailedIfAttemptable({
        statusId: status.id,
        error: BLUESKY_CROSSPOST_QUEUE_FAILED_MESSAGE
      })
      .catch(() => undefined)
  }
}

/**
 * `enqueueBlueskyCrosspost` for a status id whose actor is not already loaded
 * (the fitness import jobs). Never throws.
 */
export const enqueueBlueskyCrosspostForStatus = async (
  database: Database,
  {
    actorId,
    statusId,
    wanted
  }: { actorId: string; statusId: string; wanted?: boolean }
): Promise<void> => {
  try {
    const actor = await database.getActorFromId({ id: actorId })
    if (!actor) return
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status) return
    await enqueueBlueskyCrosspost(database, { actor, status, wanted })
  } catch (error) {
    logger.error({
      message: 'Could not queue a Bluesky cross-post',
      actorId,
      statusId,
      err: toLoggableError(error)
    })
  }
}
