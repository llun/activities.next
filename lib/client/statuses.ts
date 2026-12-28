import { EXPECTED_ACTOR_HEADER } from '@/lib/services/statuses/expectedActor'
import type { Duration } from '@/lib/services/statuses/pollDurations'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type {
  Attachment,
  PostBoxAttachment
} from '@/lib/types/domain/attachment'
import type {
  QuoteApprovalPolicy,
  QuoteState,
  Status,
  StatusLinkPreview,
  StatusNote
} from '@/lib/types/domain/status'
import {
  StatusType,
  getOriginalStatus,
  isBlueskyStatus,
  isQuoteApprovalPolicy,
  isQuoteState
} from '@/lib/types/domain/statusHelpers'
import type { Tag } from '@/lib/types/domain/tag'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import type { MediaAttachment } from '@/lib/types/mastodon/mediaAttachment'
import type { PreviewCard as MastodonPreviewCard } from '@/lib/types/mastodon/previewCard'
import type { Status as MastodonStatus } from '@/lib/types/mastodon/status'
import type { StatusReaction as MastodonStatusReaction } from '@/lib/types/mastodon/statusReaction'
import type { Translation } from '@/lib/types/mastodon/translation'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { MastodonVisibility } from '@/lib/utils/getVisibility'
import { getPostingLanguage } from '@/lib/utils/postingLanguage'
import { generatePublicId } from '@/lib/utils/publicId'
import { convertEmojisToImages } from '@/lib/utils/text/convertEmojisToImages'
import { toIdPathSegment } from '@/lib/utils/urlToId'
import { VISIBILITY_ORDER } from '@/lib/utils/visibilityText'

import { getCursorFromLinkHeader } from './accounts'
import {
  ApiRequestError,
  parseApiError,
  parseRetryAfterMs,
  throwApiError
} from './http'

// Bare HTTP reason phrases from ERROR_4xx/5xx are never user-facing copy —
// let the button fall back to its own failure message instead.
const GENERIC_HTTP_ERRORS = new Set([
  'Bad Request',
  'Unauthorized',
  'Forbidden',
  'Not Found',
  'Conflict',
  'Gone',
  'Payload Too Large',
  'Unprocessable entity',
  'Too Many Requests',
  'Internal Server Error',
  'Not Implemented',
  'Bad Gateway',
  'Service Unavailable'
])

// Throws ApiRequestError when a failed interaction response carries a specific
// human-readable `{ error }` message (such as a Bluesky refusal or busy lock).
const throwIfSpecificApiError = async (response: Response) => {
  const details = await response.json().catch(() => undefined)
  const message = typeof details?.error === 'string' ? details.error : ''
  if (message && !GENERIC_HTTP_ERRORS.has(message)) {
    throw new ApiRequestError(
      message,
      response.status,
      parseRetryAfterMs(response.headers?.get('Retry-After')),
      details
    )
  }
}

const parseTimestamp = (value: unknown, fallback: number) => {
  if (typeof value !== 'string') return fallback
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? fallback : timestamp
}

export const toStatusLinkPreviewFromCard = (
  card: MastodonPreviewCard | null | undefined
): StatusLinkPreview | undefined => {
  if (!card) return undefined
  return {
    url: card.url,
    title: card.title,
    description: card.description || null,
    type: card.type,
    siteName: card.provider_name || null,
    authorName: card.author_name || null,
    authorUrl: card.author_url || null,
    imageUrl: card.image || null,
    imageWidth: card.width || null,
    imageHeight: card.height || null,
    publishedAt: null,
    authors: (card.authors ?? []).map((author) => {
      const account = author.account
      const domain = account ? getAccountDomain(account) : null
      return {
        name: author.name,
        url: author.url,
        handle: account && domain ? `${account.username}@${domain}` : '',
        account:
          account && domain
            ? {
                id: account.id,
                username: account.username,
                domain,
                name: account.display_name,
                iconUrl: account.avatar || null
              }
            : null
      }
    })
  }
}

// The domain of a Mastodon Account: the part after '@' in `acct`, or the host
// of its profile `url` for a local account, whose `acct` is the bare username.
const getAccountDomain = (account: {
  acct: string
  url: string
}): string | null => {
  const [, domain] = account.acct.split('@')
  if (domain) return domain
  try {
    return new URL(account.url).host || null
  } catch {
    return null
  }
}

const getRecipientsFromVisibility = (
  visibility: MastodonVisibility,
  followersUrl: string
): { to: string[]; cc: string[] } => {
  switch (visibility) {
    case 'public':
      return {
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: followersUrl ? [followersUrl] : []
      }
    case 'unlisted':
      return {
        to: followersUrl ? [followersUrl] : [],
        cc: [ACTIVITY_STREAM_PUBLIC]
      }
    case 'private':
      return {
        to: followersUrl ? [followersUrl] : [],
        cc: []
      }
    case 'direct':
      return {
        to: [],
        cc: []
      }
  }
}

const getMediaTypeFromMastodonType = (type?: string): string => {
  switch (type) {
    case 'image':
      return 'image/jpeg'
    case 'gifv':
    case 'video':
      return 'video/mp4'
    case 'audio':
      return 'audio/mpeg'
    default:
      return 'application/octet-stream'
  }
}

const toCreatedNoteResult = (
  payload: unknown,
  params: {
    message: string
    contentWarning?: string
    replyStatus?: Status
    inReplyToId?: string
    quotedStatus?: Status
    quoteApprovalPolicy?: QuoteApprovalPolicy
    attachments: PostBoxAttachment[]
    visibility?: MastodonVisibility
    language?: string | null
  }
): { status: Status; attachments: Attachment[] } => {
  const mastodonStatus = payload as Partial<MastodonStatus>
  const now = Date.now()
  const createdAt = parseTimestamp(mastodonStatus.created_at, now)
  const updatedAt = mastodonStatus.edited_at
    ? parseTimestamp(mastodonStatus.edited_at, createdAt)
    : createdAt
  const statusId = mastodonStatus.uri || mastodonStatus.id || ''
  const publicId = mastodonStatus.id ?? null

  const account = mastodonStatus.account
  const actorUri = account?.uri || account?.url || ''
  let domain = ''
  let origin = ''
  if (actorUri) {
    try {
      const parsedUrl = new URL(actorUri)
      domain = parsedUrl.host
      origin = parsedUrl.origin
    } catch {
      domain = ''
      origin = ''
    }
  }
  const followersUrl = actorUri ? `${actorUri}/followers` : ''
  const actor: ActorProfile | null = account
    ? {
        id: actorUri || account.id,
        publicId: account.id ?? null,
        username: account.username ?? '',
        domain,
        ...(account.display_name ? { name: account.display_name } : {}),
        ...(account.note ? { summary: account.note } : {}),
        ...(account.avatar ? { iconUrl: account.avatar } : {}),
        ...(account.header ? { headerImageUrl: account.header } : {}),
        manuallyApprovesFollowers: Boolean(account.locked),
        tags: Array.isArray(account.emojis)
          ? account.emojis.map((emoji) => ({
              type: 'emoji' as const,
              name: `:${emoji.shortcode}:`,
              value: emoji.url
            }))
          : [],
        followersUrl,
        inboxUrl: actorUri ? `${actorUri}/inbox` : '',
        sharedInboxUrl: origin
          ? `${origin}/inbox`
          : actorUri
            ? `${actorUri}/inbox`
            : '',
        followingCount: account.following_count ?? 0,
        followersCount: account.followers_count ?? 0,
        statusCount: account.statuses_count ?? 0,
        lastStatusAt: account.last_status_at
          ? parseTimestamp(account.last_status_at, createdAt)
          : null,
        createdAt: parseTimestamp(account.created_at, createdAt)
      }
    : null

  const effectiveVisibility: MastodonVisibility =
    mastodonStatus.visibility ?? params.visibility ?? 'public'
  const { to, cc } = getRecipientsFromVisibility(
    effectiveVisibility,
    followersUrl
  )

  const mediaAttachments = Array.isArray(mastodonStatus.media_attachments)
    ? mastodonStatus.media_attachments
    : []
  const storedAttachments: Attachment[] = mediaAttachments.map(
    (mediaAttachment, index) => {
      const uploadedAttachment =
        index < params.attachments.length
          ? params.attachments[index]
          : undefined
      const meta = (
        'meta' in mediaAttachment ? mediaAttachment.meta : undefined
      ) as
        | {
            original?: { width?: number; height?: number }
            width?: number
            height?: number
          }
        | null
        | undefined
      const width =
        meta?.original?.width ?? meta?.width ?? uploadedAttachment?.width
      const height =
        meta?.original?.height ?? meta?.height ?? uploadedAttachment?.height
      const mediaType =
        uploadedAttachment?.mediaType ??
        (index >= params.attachments.length && mastodonStatus.fitness?.mimeType
          ? mastodonStatus.fitness.mimeType
          : getMediaTypeFromMastodonType(mediaAttachment.type))

      return {
        id: mediaAttachment.id,
        actorId: actor?.id ?? actorUri,
        statusId,
        type: 'Document',
        mediaType,
        url: mediaAttachment.url,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        blurhash: mediaAttachment.blurhash ?? null,
        thumbnailUrl: mediaAttachment.preview_url ?? null,
        name:
          mediaAttachment.description ??
          uploadedAttachment?.name ??
          mastodonStatus.fitness?.fileName ??
          '',
        mediaId: uploadedAttachment?.id ?? null,
        createdAt,
        updatedAt
      }
    }
  )

  const tags: Tag[] = [
    ...(Array.isArray(mastodonStatus.mentions)
      ? mastodonStatus.mentions.map((mention, index) => ({
          id: `${statusId}-mention-${index}`,
          statusId,
          type: 'mention' as const,
          name: `@${mention.acct || mention.username}`,
          value: mention.url,
          createdAt,
          updatedAt
        }))
      : []),
    ...(Array.isArray(mastodonStatus.tags)
      ? mastodonStatus.tags.map((tag, index) => ({
          id: `${statusId}-hashtag-${index}`,
          statusId,
          type: 'hashtag' as const,
          name: tag.name.startsWith('#') ? tag.name : `#${tag.name}`,
          value: tag.url,
          createdAt,
          updatedAt
        }))
      : []),
    ...(Array.isArray(mastodonStatus.emojis)
      ? mastodonStatus.emojis.map((emoji, index) => ({
          id: `${statusId}-emoji-${index}`,
          statusId,
          type: 'emoji' as const,
          name: `:${emoji.shortcode}:`,
          value: emoji.url,
          createdAt,
          updatedAt
        }))
      : [])
  ]

  const quoteEdge = (() => {
    if (mastodonStatus.quote) {
      const state: QuoteState = isQuoteState(mastodonStatus.quote.state)
        ? mastodonStatus.quote.state
        : 'accepted'
      const quotedTarget =
        'quoted_status' in mastodonStatus.quote &&
        mastodonStatus.quote.quoted_status
          ? (mastodonStatus.quote.quoted_status as Partial<MastodonStatus>)
          : null
      const quotedStatusId =
        params.quotedStatus?.id ??
        quotedTarget?.uri ??
        quotedTarget?.id ??
        ('quoted_status_id' in mastodonStatus.quote
          ? mastodonStatus.quote.quoted_status_id
          : null) ??
        ''
      if (quotedStatusId) {
        const quotedOriginal = params.quotedStatus
          ? getOriginalStatus(params.quotedStatus)
          : null
        return {
          quotedStatusId,
          quotedStatusUrl:
            quotedTarget?.url ?? quotedOriginal?.url ?? quotedStatusId,
          state
        }
      }
    }
    if (params.quotedStatus?.id) {
      const quotedOriginal = getOriginalStatus(params.quotedStatus)
      return {
        quotedStatusId: params.quotedStatus.id,
        quotedStatusUrl: quotedOriginal.url || params.quotedStatus.id,
        state: 'accepted' as const
      }
    }
    return undefined
  })()

  const resolvedQuotePolicy: QuoteApprovalPolicy | undefined = (() => {
    const automatic = mastodonStatus.quote_approval?.automatic
    if (Array.isArray(automatic)) {
      if (automatic.includes('public')) return 'public'
      if (automatic.includes('followers')) return 'followers'
      return 'nobody'
    }
    return params.quoteApprovalPolicy
  })()

  const spoilerText =
    mastodonStatus.spoiler_text !== undefined
      ? mastodonStatus.spoiler_text
      : (params.contentWarning ?? '')
  const linkPreview = toStatusLinkPreviewFromCard(mastodonStatus.card)

  // The reply target may be a boost of the Bluesky post.
  const replyIsBluesky = Boolean(
    params.replyStatus && isBlueskyStatus(params.replyStatus)
  )
  const status: StatusNote = {
    id: statusId,
    publicId,
    url: mastodonStatus.url || statusId,
    actorId: actor?.id ?? actorUri,
    actor,
    type: StatusType.enum.Note,
    text:
      typeof mastodonStatus.text === 'string'
        ? mastodonStatus.text
        : params.message,
    ...(typeof mastodonStatus.content === 'string'
      ? {
          sanitizedHtml: withLocalEmojiImages(
            mastodonStatus.content,
            mastodonStatus.emojis
          )
        }
      : {}),
    summary: spoilerText.trim().length > 0 ? spoilerText : null,
    sensitive: Boolean(mastodonStatus.sensitive),
    language: mastodonStatus.language ?? params.language ?? null,
    applicationName: mastodonStatus.application?.name ?? null,
    applicationWebsite: mastodonStatus.application?.website ?? null,
    to,
    cc,
    edits: [],
    reply:
      params.replyStatus?.id ??
      params.inReplyToId ??
      mastodonStatus.in_reply_to_id ??
      '',
    replies: [],
    totalReplies: mastodonStatus.replies_count ?? 0,
    actorAnnounceStatusId: null,
    isActorLiked: Boolean(mastodonStatus.favourited),
    isActorBookmarked: Boolean(mastodonStatus.bookmarked),
    // A reply to a Bluesky post is the linked account's Bluesky post.
    isLocalActor: !replyIsBluesky,
    ...(replyIsBluesky ? { network: 'bluesky' as const } : {}),
    totalLikes: mastodonStatus.favourites_count ?? 0,
    totalShares: mastodonStatus.reblogs_count ?? 0,
    reactions:
      mastodonStatus.pleroma?.emoji_reactions ?? mastodonStatus.reactions ?? [],
    attachments: storedAttachments,
    tags,
    ...(linkPreview ? { linkPreview } : {}),
    ...(mastodonStatus.fitness ? { fitness: mastodonStatus.fitness } : {}),
    ...(quoteEdge ? { quote: quoteEdge } : {}),
    ...(resolvedQuotePolicy
      ? { quoteApprovalPolicy: resolvedQuotePolicy }
      : {}),
    ...(mastodonStatus.bluesky_crosspost !== undefined
      ? { blueskyCrosspost: mastodonStatus.bluesky_crosspost }
      : {}),
    createdAt,
    updatedAt
  }

  return {
    status,
    attachments: storedAttachments
  }
}

export interface CreateNoteParams {
  message: string
  contentWarning?: string
  replyStatus?: Status
  inReplyToId?: string
  quotedStatus?: Status
  quoteApprovalPolicy?: QuoteApprovalPolicy
  attachments?: PostBoxAttachment[]
  fitnessFileId?: string
  visibility?: MastodonVisibility
  language?: string | null
  /** Mastodon `sensitive`; omit to take the author's Settings default. */
  sensitive?: boolean
  /** Also post to the linked Bluesky account; omit when none is linked. */
  blueskyCrosspost?: boolean
  idempotencyKey?: string
  /** Sent as `Activities-Expected-Actor`: the server refuses a different signed-in actor. */
  expectedActorId?: string
  signal?: AbortSignal
}

export const createNote = async ({
  message,
  contentWarning,
  replyStatus,
  inReplyToId,
  quotedStatus,
  quoteApprovalPolicy,
  attachments = [],
  fitnessFileId,
  visibility,
  language,
  sensitive,
  blueskyCrosspost,
  idempotencyKey,
  expectedActorId,
  signal
}: CreateNoteParams) => {
  if (
    message.trim().length === 0 &&
    attachments.length === 0 &&
    !fitnessFileId
  ) {
    throw new Error('Message or attachments must not be empty')
  }

  const resolvedReplyId = inReplyToId ?? replyStatus?.id
  const resolvedIdempotencyKey = idempotencyKey?.trim() || generatePublicId()
  const mediaIds = attachments.map((attachment) => attachment.id)

  const response = await fetch('/api/v1/statuses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': resolvedIdempotencyKey,
      ...(expectedActorId ? { [EXPECTED_ACTOR_HEADER]: expectedActorId } : {})
    },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      status: message,
      ...(contentWarning !== undefined ? { spoiler_text: contentWarning } : {}),
      ...(resolvedReplyId ? { in_reply_to_id: resolvedReplyId } : {}),
      ...(quotedStatus?.id ? { quoted_status_id: quotedStatus.id } : {}),
      ...(quoteApprovalPolicy
        ? { quote_approval_policy: quoteApprovalPolicy }
        : {}),
      ...(mediaIds.length > 0 ? { media_ids: mediaIds } : {}),
      ...(fitnessFileId ? { fitness_file_id: fitnessFileId } : {}),
      ...(visibility ? { visibility } : {}),
      ...(language ? { language } : {}),
      ...(sensitive !== undefined ? { sensitive } : {}),
      ...(blueskyCrosspost !== undefined
        ? { bluesky_crosspost: blueskyCrosspost }
        : {})
    })
  })
  if (response.status !== 200) {
    await throwApiError(response, 'Fail to create a new note')
  }

  const json = await response.json()
  return toCreatedNoteResult(json, {
    message,
    contentWarning,
    replyStatus,
    inReplyToId: resolvedReplyId,
    quotedStatus,
    quoteApprovalPolicy,
    attachments,
    visibility,
    language
  })
}

// Mastodon `content` keeps custom emoji as `:shortcode:` text (clients draw
// them from `emojis`). The web composer shows this content straight after
// posting or editing, so draw them as the server-rendered status would. Safe
// only because the content is this server's sanitized HTML and the emoji are
// this server's own (a created or edited status is always local): there is no
// second sanitize pass here, so never use it for remote or quoted statuses.
const withLocalEmojiImages = (
  content: string,
  emojis: MastodonStatus['emojis'] | undefined
) =>
  convertEmojisToImages(
    content,
    Array.isArray(emojis)
      ? emojis.map((emoji) => ({
          type: 'emoji' as const,
          name: `:${emoji.shortcode}:`,
          value: emoji.url
        }))
      : []
  )

export interface UpdateNoteParams {
  statusId: string
  message?: string
  contentWarning?: string
  attachments?: PostBoxAttachment[]
  /**
   * Alt text and focal point edits for attached media (Mastodon
   * `media_attributes`); a key left out is left alone. `focus` is "x,y".
   */
  mediaAttributes?: { id: string; description?: string; focus?: string }[]
  /** The post's declared language; omit to leave it as it is. */
  language?: string
  /** Mastodon `sensitive`; omit to leave it as it is. */
  sensitive?: boolean
}

export interface UpdateNoteResult {
  /** The post's declared language and sensitive flag after the edit. */
  language?: string | null
  sensitive?: boolean
  content: string
  spoilerText: string
  mediaAttachments: MediaAttachment[]
  linkPreview?: StatusLinkPreview | null
  status: {
    id: string
    text: string | null
    createdAt: number
    updatedAt?: number
    reply: string
  }
}

export const updateNote = async ({
  statusId,
  message,
  contentWarning,
  attachments,
  mediaAttributes,
  language,
  sensitive
}: UpdateNoteParams): Promise<UpdateNoteResult> => {
  const hasMessageChange = message !== undefined
  const hasAttachmentChanges = attachments !== undefined
  const hasMediaAttributes = mediaAttributes !== undefined

  if (
    !hasMessageChange &&
    contentWarning === undefined &&
    !hasAttachmentChanges &&
    !hasMediaAttributes &&
    language === undefined &&
    sensitive === undefined
  ) {
    throw new Error('Message, content warning, or attachments must be provided')
  }

  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        ...(hasMessageChange ? { status: message } : {}),
        ...(contentWarning !== undefined
          ? { spoiler_text: contentWarning }
          : {}),
        ...(attachments !== undefined
          ? { media_ids: attachments.map((attachment) => attachment.id) }
          : {}),
        ...(mediaAttributes !== undefined
          ? {
              media_attributes: mediaAttributes.map((attribute) => ({
                id: attribute.id,
                ...(attribute.description !== undefined
                  ? { description: attribute.description }
                  : {}),
                ...(attribute.focus !== undefined
                  ? { focus: attribute.focus }
                  : {})
              }))
            }
          : {}),
        ...(language !== undefined ? { language } : {}),
        ...(sensitive !== undefined ? { sensitive } : {})
      })
    }
  )
  if (response.status !== 200) {
    await throwApiError(response, 'Fail to update the note')
  }

  const mastodonStatus = await response.json()
  const createdAt = parseTimestamp(mastodonStatus.created_at, Date.now())
  return {
    content:
      typeof mastodonStatus.content === 'string'
        ? withLocalEmojiImages(mastodonStatus.content, mastodonStatus.emojis)
        : mastodonStatus.content,
    spoilerText: mastodonStatus.spoiler_text ?? '',
    language:
      typeof mastodonStatus.language === 'string'
        ? mastodonStatus.language
        : (language ?? null),
    // A response without the field falls back to what was sent (or nothing),
    // never to false, so the caller keeps the post's own flag.
    sensitive:
      typeof mastodonStatus.sensitive === 'boolean'
        ? mastodonStatus.sensitive
        : sensitive,
    mediaAttachments: Array.isArray(mastodonStatus.media_attachments)
      ? mastodonStatus.media_attachments
      : [],
    linkPreview: toStatusLinkPreviewFromCard(mastodonStatus.card) ?? null,
    status: {
      id: mastodonStatus.uri ?? mastodonStatus.id,
      text: mastodonStatus.text ?? null,
      createdAt,
      updatedAt: mastodonStatus.edited_at
        ? parseTimestamp(mastodonStatus.edited_at, createdAt)
        : undefined,
      reply: mastodonStatus.in_reply_to_id || ''
    }
  }
}

export interface UpdateStatusVisibilityParams {
  statusId: string
  visibility: MastodonVisibility
}

export const updateStatusVisibility = async ({
  statusId,
  visibility
}: UpdateStatusVisibilityParams): Promise<boolean> => {
  try {
    const response = await fetch(
      `/api/v1/statuses/${toIdPathSegment(statusId)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ visibility })
      }
    )
    return response.status === 200
  } catch {
    return false
  }
}

export interface CreatePollParams {
  message: string
  contentWarning?: string
  choices: string[]
  durationInSeconds: Duration
  pollType?: 'oneOf' | 'anyOf'
  replyStatus?: Status
  inReplyToId?: string
  visibility?: MastodonVisibility
  /** Omit to take the author's "Who can quote". */
  quoteApprovalPolicy?: QuoteApprovalPolicy
  language?: string | null
  /** Mastodon `sensitive`; omit to take the author's Settings default. */
  sensitive?: boolean
  /** Also post to the linked Bluesky account; omit when none is linked. */
  blueskyCrosspost?: boolean
  idempotencyKey?: string
  /** Sent as `Activities-Expected-Actor`: the server refuses a different signed-in actor. */
  expectedActorId?: string
  signal?: AbortSignal
}

export const createPoll = async ({
  message,
  contentWarning,
  choices,
  durationInSeconds,
  pollType,
  replyStatus,
  inReplyToId,
  visibility,
  quoteApprovalPolicy,
  language,
  sensitive,
  blueskyCrosspost,
  idempotencyKey,
  expectedActorId,
  signal
}: CreatePollParams) => {
  if (message.trim().length === 0 && choices.length === 0) {
    throw new Error('Message or choices must not be empty')
  }

  for (const choice of choices) {
    if (choice.trim().length === 0) {
      throw new Error('Choice text must not be empty')
    }
  }

  const resolvedReplyId = inReplyToId ?? replyStatus?.id
  const resolvedIdempotencyKey = idempotencyKey?.trim() || generatePublicId()

  const response = await fetch('/api/v1/statuses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': resolvedIdempotencyKey,
      ...(expectedActorId ? { [EXPECTED_ACTOR_HEADER]: expectedActorId } : {})
    },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      status: message,
      ...(contentWarning !== undefined ? { spoiler_text: contentWarning } : {}),
      ...(resolvedReplyId ? { in_reply_to_id: resolvedReplyId } : {}),
      ...(visibility ? { visibility } : {}),
      ...(quoteApprovalPolicy
        ? { quote_approval_policy: quoteApprovalPolicy }
        : {}),
      ...(language ? { language } : {}),
      ...(sensitive !== undefined ? { sensitive } : {}),
      ...(blueskyCrosspost !== undefined
        ? { bluesky_crosspost: blueskyCrosspost }
        : {}),
      poll: {
        options: choices,
        expires_in: durationInSeconds,
        ...(pollType ? { multiple: pollType === 'anyOf' } : {})
      }
    })
  })
  if (response.status !== 200) {
    await throwApiError(response, 'Fail to create a new poll')
  }
}

export interface DefaultStatusParams {
  statusId: string
}

/**
 * Deletes a status using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/statuses/#delete
 */
export const deleteStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    return false
  }

  return true
}

/**
 * Reblogs/reposts a status using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/statuses/#boost
 */
export const repostStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/reblog`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    await throwIfSpecificApiError(response)
    return null
  }
  const mastodonStatus = await response.json()
  return { statusId: mastodonStatus.id }
}

/**
 * Undoes a reblog/repost using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/statuses/#unreblog
 */
export const undoRepostStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/unreblog`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    await throwIfSpecificApiError(response)
    return null
  }
  const mastodonStatus = await response.json()
  return { statusId: mastodonStatus.id }
}

export interface TranslateStatusParams extends DefaultStatusParams {
  // Target language as an ISO 639-1 code. Omitted lets the server default to
  // its primary language.
  language?: string
}

/**
 * Translates a status using the Mastodon-compatible translate API. Returns the
 * Translation entity, or null when the server cannot translate it (no backend,
 * unsupported language, non-public status, or a backend failure).
 * @see https://docs.joinmastodon.org/methods/statuses/#translate
 */
export const translateStatus = async ({
  statusId,
  language
}: TranslateStatusParams): Promise<Translation | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/translate`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(language ? { lang: language } : {})
    }
  )
  if (response.status !== 200) return null
  return (await response.json()) as Translation
}

export interface TranslationCapability {
  // Whether a translation backend is configured on this server.
  enabled: boolean
  // The server's primary language (ISO 639-1); the default translation target.
  defaultLanguage: string | null
}

let translationCapabilityPromise: Promise<TranslationCapability> | null = null

export const resetTranslationCapabilityForTesting = () => {
  translationCapabilityPromise = null
}

export const resetTranslationLanguagesForTesting = () => {
  translationLanguagesPromise = null
}

/**
 * Reads the server's translation capability from `/api/v2/instance`, memoized
 * for the session so every post does not refetch it. Used by the Translate
 * control to avoid showing a dead button when no backend is configured.
 */
export const getTranslationCapability = (): Promise<TranslationCapability> => {
  if (!translationCapabilityPromise) {
    translationCapabilityPromise = fetch('/api/v2/instance')
      .then((response) => {
        if (!response.ok) {
          throw new Error('Failed to fetch server capability')
        }
        return response.json()
      })
      .then((data) => ({
        enabled: Boolean(data?.configuration?.translation?.enabled),
        defaultLanguage: Array.isArray(data?.languages)
          ? (data.languages[0] ?? null)
          : null
      }))
      .catch(() => {
        // Don't pin a transient failure for the whole session — clear the memo
        // so a later call can retry once the network/backend recovers.
        translationCapabilityPromise = null
        return { enabled: false, defaultLanguage: null }
      })
  }
  return translationCapabilityPromise
}

/**
 * Favourites/likes a status using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/statuses/#favourite
 */
export const likeStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/favourite`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    await throwIfSpecificApiError(response)
    return false
  }
  return true
}

/**
 * The outcome of a reaction write. A 4xx that the user cannot retry away (the
 * per-actor cap, an emoji this instance rejects) carries the server's own
 * message so the row can say what actually went wrong instead of inviting a
 * retry that will always fail the same way.
 */
export type ReactionUpdateResult =
  | { ok: true; reactions: MastodonStatusReaction[] }
  | { ok: false; error?: string }

const toReactionUpdateResult = async (
  response: Response
): Promise<ReactionUpdateResult> => {
  if (!response.ok) {
    // Only a 422 the route deliberately marked with a `reason` carries copy
    // meant for a person. Every other 4xx answers with the bare HTTP reason
    // phrase ('Unauthorized', 'Not Found'), which must never be shown as if it
    // explained the failure — those fall through to the caller's own wording.
    if (response.status === 422) {
      const body = (await response.json().catch(() => null)) as {
        error?: unknown
        reason?: unknown
      } | null
      if (
        typeof body?.reason === 'string' &&
        typeof body.error === 'string' &&
        body.error.length > 0
      ) {
        return { ok: false, error: body.error }
      }
    }
    return { ok: false }
  }
  const status = (await response.json()) as MastodonStatus
  return {
    ok: true,
    reactions: status.pleroma?.emoji_reactions ?? status.reactions ?? []
  }
}

/**
 * Adds the current actor's emoji reaction to a status and returns the updated
 * reaction rollups, or a failure the caller can use to revert its optimistic
 * chip. `name` is a unicode emoji or a local custom-emoji shortcode.
 *
 * Uses the Pleroma/Akkoma dialect, which is the primary reaction surface (the
 * glitch-soc `react`/`unreact` routes are aliases over the same store). This is
 * an ecosystem extension, not core Mastodon API.
 * @see https://docs.akkoma.dev/stable/development/API/pleroma_api/
 */
export const reactToStatus = async ({
  statusId,
  name
}: DefaultStatusParams & { name: string }): Promise<ReactionUpdateResult> => {
  const response = await fetch(
    `/api/v1/pleroma/statuses/${toIdPathSegment(statusId)}/reactions/${encodeURIComponent(name)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  return toReactionUpdateResult(response)
}

/**
 * Removes the current actor's emoji reaction from a status and returns the
 * updated rollups, or a failure the caller can use to revert.
 */
export const unreactFromStatus = async ({
  statusId,
  name
}: DefaultStatusParams & { name: string }): Promise<ReactionUpdateResult> => {
  const response = await fetch(
    `/api/v1/pleroma/statuses/${toIdPathSegment(statusId)}/reactions/${encodeURIComponent(name)}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  return toReactionUpdateResult(response)
}

export const bookmarkStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/bookmark`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  return response.status === 200
}

export const undoBookmarkStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/unbookmark`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  return response.status === 200
}

export interface PinStatusResult {
  ok: boolean
  /** The HTTP status, e.g. 422 for the pin limit. */
  status: number
}

const setStatusPinned = async (
  statusId: string,
  action: 'pin' | 'unpin'
): Promise<PinStatusResult> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/${action}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' } }
  )
  return { ok: response.ok, status: response.status }
}

/** @see https://docs.joinmastodon.org/methods/statuses/#pin */
export const pinStatus = ({ statusId }: DefaultStatusParams) =>
  setStatusPinned(statusId, 'pin')

/** @see https://docs.joinmastodon.org/methods/statuses/#unpin */
export const unpinStatus = ({ statusId }: DefaultStatusParams) =>
  setStatusPinned(statusId, 'unpin')

/**
 * Unfavourites/unlikes a status using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/statuses/#unfavourite
 */
export const undoLikeStatus = async ({ statusId }: DefaultStatusParams) => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/unfavourite`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    await throwIfSpecificApiError(response)
    return false
  }
  return true
}

// A map of source language (ISO 639-1) → the target languages the configured
// backend can translate it into.
export type TranslationLanguages = Record<string, string[]>

let translationLanguagesPromise: Promise<TranslationLanguages> | null = null

/**
 * Reads the supported source→target language pairs from
 * `/api/v1/instance/translation_languages`, memoized for the session. Used to
 * populate the Translate control's target-language picker.
 * @see https://docs.joinmastodon.org/methods/instance/#translation_languages
 */
export const getTranslationLanguages = (): Promise<TranslationLanguages> => {
  if (!translationLanguagesPromise) {
    translationLanguagesPromise = fetch(
      '/api/v1/instance/translation_languages'
    )
      .then((response) => {
        // Throw on a non-OK status so an HTTP 5xx falls through to the catch
        // and clears the memo too — not just network rejections.
        if (!response.ok) {
          throw new Error('Failed to fetch translation languages')
        }
        return response.json()
      })
      .then((data): TranslationLanguages =>
        data && typeof data === 'object' ? data : {}
      )
      .catch(() => {
        // Don't pin a transient failure for the whole session — clear the memo
        // so a later call can retry once the network/backend recovers.
        translationLanguagesPromise = null
        return {}
      })
  }
  return translationLanguagesPromise
}

export interface GetStatusFavouritedByParams extends DefaultStatusParams {
  limit?: number
  /** The `max_id` cursor of the previous page's `next` link. */
  maxId?: string
}

export interface StatusFavouritedByResult {
  /** False when the server did not answer with the list (any non-200). */
  ok: boolean
  accounts: MastodonAccount[]
  total: number
  limit: number
  /** The next (older) page's cursor, or null when this is the last page. */
  nextMaxId: string | null
}

export const getStatusFavouritedBy = async ({
  statusId,
  limit,
  maxId
}: GetStatusFavouritedByParams): Promise<StatusFavouritedByResult> => {
  const query = new URLSearchParams()
  if (typeof limit === 'number') {
    query.append('limit', `${limit}`)
  }
  if (maxId) {
    query.append('max_id', maxId)
  }
  const path = `/api/v1/statuses/${toIdPathSegment(statusId)}/favourited_by${
    query.toString().length > 0 ? `?${query.toString()}` : ''
  }`

  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' }
  })

  if (response.status !== 200) {
    return {
      ok: false,
      accounts: [],
      total: 0,
      limit: limit ?? 0,
      nextMaxId: null
    }
  }

  const parseHeaderNumber = (value: string | null, fallback: number) => {
    const parsed = parseInt(value ?? '', 10)
    return Number.isNaN(parsed) ? fallback : parsed
  }

  const accounts = (
    (await response.json()) as (MastodonAccount | null)[]
  ).filter((account): account is MastodonAccount => Boolean(account))
  const resolvedTotal = parseHeaderNumber(
    response.headers.get('X-Total-Count'),
    accounts.length
  )
  const resolvedLimit = parseHeaderNumber(
    response.headers.get('X-Limit'),
    limit ?? accounts.length
  )

  return {
    ok: true,
    accounts,
    total: resolvedTotal,
    limit: resolvedLimit,
    // The route pages by cursor (Mastodon's Link header), never by offset.
    nextMaxId: getCursorFromLinkHeader(response.headers.get('Link'), 'next')
  }
}

export interface VotePollParams {
  statusId: string
  choices: number[]
}

export const votePoll = async ({ statusId, choices }: VotePollParams) => {
  const response = await fetch('/api/v1/accounts/vote', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ statusId, choices })
  })
  if (response.status !== 200) {
    throw new Error('Failed to vote')
  }
  return response.json()
}

// Reads a specific cursor query param from a rel in the Link header. The quotes
// endpoint paginates with max_id (next) / since_id (prev) rather than min_id.
const getLinkCursor = (
  linkHeader: string | null,
  rel: string,
  param: string
) => {
  if (!linkHeader) return null
  const link = linkHeader
    .split(',')
    .map((item) => item.trim())
    .find((item) => item.endsWith(`rel="${rel}"`))
  const url = link?.match(/<([^>]+)>/)?.[1]
  if (!url) return null
  return new URL(url).searchParams.get(param)
}

export interface GetStatusQuotesParams {
  statusId: string
  limit?: number
  maxId?: string
  sinceId?: string
}

export interface GetStatusQuotesResult {
  statuses: MastodonStatus[]
  nextMaxId: string | null
  prevSinceId: string | null
}

export const getStatusQuotes = async ({
  statusId,
  limit,
  maxId,
  sinceId
}: GetStatusQuotesParams): Promise<GetStatusQuotesResult> => {
  const url = new URL(
    `${window.origin}/api/v1/statuses/${toIdPathSegment(statusId)}/quotes`
  )
  if (limit) url.searchParams.set('limit', `${limit}`)
  if (maxId) url.searchParams.set('max_id', maxId)
  if (sinceId) url.searchParams.set('since_id', sinceId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (response.status !== 200) {
    return { statuses: [], nextMaxId: null, prevSinceId: null }
  }

  const linkHeader = response.headers.get('Link')
  return {
    statuses: (await response.json()) as MastodonStatus[],
    nextMaxId: getLinkCursor(linkHeader, 'next', 'max_id'),
    prevSinceId: getLinkCursor(linkHeader, 'prev', 'since_id')
  }
}

// Fetch a single status by id (Mastodon shape). Returns null when the status is
// not found OR not readable by the caller (the route 404s in both cases), so a
// quote card never renders content the viewer isn't allowed to see.
export const getStatusById = async (
  statusId: string
): Promise<MastodonStatus | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' }
    }
  )
  if (response.status !== 200) return null
  return (await response.json()) as MastodonStatus
}

/**
 * Like `getStatusById`, but only a 404 means "gone or hidden": 401, 5xx and
 * every other failure throws (`ApiRequestError`), and a network failure
 * propagates as `TypeError`, so a caller can tell "unreadable" from "offline".
 */
export const getStatusIfReadable = async (
  statusId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<MastodonStatus | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {})
    }
  )
  if (response.status === 404) return null
  if (response.status !== 200) {
    await throwApiError(response, 'Failed to load post')
  }
  return (await response.json()) as MastodonStatus
}

/**
 * The same status in the web's own domain shape (`?format=activities_next`),
 * the one the timelines hand the feed, so a card can take a finished body
 * (fitness, route map, caption) without a reload. A 404 means gone or hidden
 * from the viewer; every other failure throws (`ApiRequestError`).
 */
export const getStatusForWeb = async (
  statusId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<Status | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}?format=activities_next`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {})
    }
  )
  if (response.status === 404) return null
  if (response.status !== 200) {
    await throwApiError(response, 'Failed to load post')
  }
  const data = (await response.json()) as { status?: Status }
  return data.status ?? null
}

export interface RevokeStatusQuoteParams {
  quotedStatusId: string
  quotingStatusId: string
}

export const revokeStatusQuote = async ({
  quotedStatusId,
  quotingStatusId
}: RevokeStatusQuoteParams): Promise<MastodonStatus | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(quotedStatusId)}/quotes/${toIdPathSegment(quotingStatusId)}/revoke`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' } }
  )
  if (response.status !== 200) return null
  return (await response.json()) as MastodonStatus
}

export interface UpdateStatusInteractionPolicyParams {
  statusId: string
  quoteApprovalPolicy: QuoteApprovalPolicy
}

export const updateStatusInteractionPolicy = async ({
  statusId,
  quoteApprovalPolicy
}: UpdateStatusInteractionPolicyParams): Promise<MastodonStatus | null> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/interaction_policy`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quote_approval_policy: quoteApprovalPolicy })
    }
  )
  if (response.status !== 200) return null
  return (await response.json()) as MastodonStatus
}

// The default quote-approval policy for new statuses (Mastodon 4.5
// posting:default:quote_policy). Falls back to 'public' on any failure.
export const getDefaultQuotePolicy = async (): Promise<QuoteApprovalPolicy> => {
  try {
    const response = await fetch('/api/v1/preferences', {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
    if (response.status !== 200) return 'public'
    const preferences = (await response.json()) as Record<string, unknown>
    const policy = preferences['posting:default:quote_policy']
    return isQuoteApprovalPolicy(policy) ? policy : 'public'
  } catch {
    return 'public'
  }
}

export interface PostingDefaults {
  /**
   * Settings' "Posting privacy". Undefined when it could not be read: never
   * take that for Public, leave the post's visibility out instead.
   */
  visibility?: MastodonVisibility
  /** Settings' "Who can quote"; undefined likewise, never "Anyone". */
  quotePolicy?: QuoteApprovalPolicy
  /** Settings' posting language, as the server applies it (`en` when unset). */
  language: string
  /** Settings' "Mark media as sensitive by default". */
  sensitive: boolean
}

// The author's posting defaults (Mastodon `GET /api/v1/preferences`): what the
// composer shows for a new post. On any failure
// the visibility and the quote policy stay unknown and the rest falls back to
// the instance's posting language / not sensitive.
export const getPostingDefaults = async (): Promise<PostingDefaults> => {
  const fallback: PostingDefaults = {
    language: getPostingLanguage(null),
    sensitive: false
  }
  try {
    const response = await fetch('/api/v1/preferences', {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
    if (response.status !== 200) return fallback
    const preferences = (await response.json()) as Record<string, unknown>
    const policy = preferences['posting:default:quote_policy']
    const language = preferences['posting:default:language']
    const visibility = preferences['posting:default:visibility']
    return {
      visibility: VISIBILITY_ORDER.find((value) => value === visibility),
      quotePolicy: isQuoteApprovalPolicy(policy) ? policy : undefined,
      language: getPostingLanguage(
        typeof language === 'string' ? language : null
      ),
      sensitive: preferences['posting:default:sensitive'] === true
    }
  } catch {
    return fallback
  }
}

export const retryFitnessProcessing = async (
  statusId: string
): Promise<{ statusId: string; retried: number }> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/retry-fitness`,
    { method: 'POST' }
  )

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to retry fitness processing.'
    )
    throw new Error(errorDetails)
  }

  return response.json()
}

/**
 * Sends a failed Bluesky cross-post again. Answers the cross-post's new state
 * (pending) from the returned status; throws ApiRequestError on `{ error }`.
 */
export const retryBlueskyCrosspost = async (
  statusId: string
): Promise<NonNullable<StatusNote['blueskyCrosspost']>> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/bluesky_crosspost/retry`,
    { method: 'POST' }
  )
  if (!response.ok) {
    await throwApiError(response, 'Unable to retry posting to Bluesky.')
  }
  const json = (await response.json().catch(() => null)) as {
    bluesky_crosspost?: StatusNote['blueskyCrosspost']
  } | null
  return json?.bluesky_crosspost ?? { state: 'pending', url: null, error: null }
}

export interface GetBookmarksParams {
  limit?: number
  maxBookmarkId?: string
  minBookmarkId?: string
  /** One folder's id, or `none` for the unfiled bookmarks. */
  folderId?: string
}

export interface GetBookmarksResult {
  statuses: Status[]
  nextMaxBookmarkId: string | null
  prevMinBookmarkId: string | null
}

export const getBookmarks = async ({
  limit,
  maxBookmarkId,
  minBookmarkId,
  folderId
}: GetBookmarksParams = {}): Promise<GetBookmarksResult> => {
  const url = new URL(`${window.origin}/api/v1/bookmarks`)
  url.searchParams.set('format', 'activities_next')
  if (limit) url.searchParams.set('limit', `${limit}`)
  if (maxBookmarkId) url.searchParams.set('max_id', maxBookmarkId)
  if (minBookmarkId) url.searchParams.set('min_id', minBookmarkId)
  if (folderId) url.searchParams.set('folder_id', folderId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    return {
      statuses: [],
      nextMaxBookmarkId: null,
      prevMinBookmarkId: null
    }
  }

  const data = (await response.json()) as Partial<GetBookmarksResult>
  return {
    statuses: data.statuses ?? [],
    nextMaxBookmarkId: data.nextMaxBookmarkId ?? null,
    prevMinBookmarkId: data.prevMinBookmarkId ?? null
  }
}

export interface GetFavouritesParams {
  limit?: number
  maxFavouriteId?: string
  minFavouriteId?: string
}

export interface GetFavouritesResult {
  statuses: Status[]
  nextMaxFavouriteId: string | null
  prevMinFavouriteId: string | null
}

export const getFavourites = async ({
  limit,
  maxFavouriteId,
  minFavouriteId
}: GetFavouritesParams = {}): Promise<GetFavouritesResult> => {
  const url = new URL(`${window.origin}/api/v1/favourites`)
  url.searchParams.set('format', 'activities_next')
  if (limit) url.searchParams.set('limit', `${limit}`)
  if (maxFavouriteId) url.searchParams.set('max_id', maxFavouriteId)
  if (minFavouriteId) url.searchParams.set('min_id', minFavouriteId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    return {
      statuses: [],
      nextMaxFavouriteId: null,
      prevMinFavouriteId: null
    }
  }

  const data = (await response.json()) as Partial<GetFavouritesResult>
  return {
    statuses: data.statuses ?? [],
    nextMaxFavouriteId: data.nextMaxFavouriteId ?? null,
    prevMinFavouriteId: data.prevMinFavouriteId ?? null
  }
}

export interface ReconcileStatusesParams {
  statusIds: string[]
  signal?: AbortSignal
}

export interface ReconcileStatusesResult {
  statuses: Status[]
  removedStatusIds: string[]
}

export async function reconcileCachedStatuses({
  statusIds,
  signal
}: ReconcileStatusesParams): Promise<ReconcileStatusesResult> {
  if (statusIds.length === 0) {
    return { statuses: [], removedStatusIds: [] }
  }

  const response = await fetch('/api/v1/statuses/reconcile', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ statusIds: statusIds.slice(0, 80) }),
    signal
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to reconcile posts')
  }

  const data = (await response.json()) as Partial<ReconcileStatusesResult>
  return {
    statuses: data.statuses ?? [],
    removedStatusIds: data.removedStatusIds ?? []
  }
}

export interface StatusThreadPage {
  ancestors: Status[]
  descendants: Status[]
  hasMoreAncestors: boolean
  hasMoreDescendants: boolean
}

export interface GetStatusThreadParams {
  statusId: string
  ancestorsLimit: number
  descendantsLimit: number
  signal?: AbortSignal
}

/**
 * The post page's thread with larger limits (`GET /api/v1/statuses/:id/thread`,
 * the web client's own route): the same domain statuses the page rendered, so
 * the result replaces the page's thread as it is. A 404 means the status is
 * gone or hidden from the viewer; it and every other failure throw
 * (`ApiRequestError`).
 */
export const getStatusThread = async ({
  statusId,
  ancestorsLimit,
  descendantsLimit,
  signal
}: GetStatusThreadParams): Promise<StatusThreadPage> => {
  const query = new URLSearchParams({
    ancestors_limit: `${ancestorsLimit}`,
    descendants_limit: `${descendantsLimit}`
  })
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/thread?${query.toString()}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {})
    }
  )
  if (response.status !== 200) {
    await throwApiError(response, 'Failed to load the conversation')
  }
  const data = (await response.json()) as Partial<StatusThreadPage>
  return {
    ancestors: Array.isArray(data.ancestors) ? data.ancestors : [],
    descendants: Array.isArray(data.descendants) ? data.descendants : [],
    hasMoreAncestors: data.hasMoreAncestors === true,
    hasMoreDescendants: data.hasMoreDescendants === true
  }
}
