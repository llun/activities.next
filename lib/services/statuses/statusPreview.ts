import type { Metadata } from 'next'

import { getConfig } from '@/lib/config'
import type { Database } from '@/lib/database/types'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import { isPublicLocalProfile } from '@/lib/services/fediverseCreator/metadata'
import {
  applyFiltersToStatus,
  getActiveFilters
} from '@/lib/services/filters/applyFilters'
import { isActorApprovalPending } from '@/lib/services/guards/accountState'
import { getMediaPathFromFileUrl } from '@/lib/services/medias/mediaFileUrl'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type Attachment,
  isFitnessAttachment
} from '@/lib/types/domain/attachment'
import type { EditableStatus, Status } from '@/lib/types/domain/status'
import { StatusType, getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'

export const PREVIEW_IMAGE_MAX_EDGE = 1200
export const PREVIEW_IMAGE_JPEG_QUALITY = 80
const MAX_PREVIEW_DESCRIPTION_LENGTH = 160

export interface PreviewDimensions {
  width: number
  height: number
}

/**
 * Dimensions produced by `sharp.resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })`.
 * Matches libvips rounding so `og:image:width` and `og:image:height` agree with the JPEG served.
 */
export const fitPreviewDimensions = (
  width: number,
  height: number,
  maxEdge = PREVIEW_IMAGE_MAX_EDGE
): PreviewDimensions => {
  if (width <= maxEdge && height <= maxEdge) {
    return { width, height }
  }
  if (width >= height) {
    return {
      width: maxEdge,
      height: Math.max(1, Math.round(height * (maxEdge / width)))
    }
  }
  return {
    width: Math.max(1, Math.round(width * (maxEdge / height))),
    height: maxEdge
  }
}

export const truncatePreviewDescription = (text: string): string => {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (Array.from(normalized).length <= MAX_PREVIEW_DESCRIPTION_LENGTH) {
    return normalized
  }
  // By code point, so an emoji is never cut in half.
  const cut = Array.from(normalized).slice(
    0,
    MAX_PREVIEW_DESCRIPTION_LENGTH - 1
  )
  return `${cut.join('').trimEnd()}…`
}

export const formatActorCardTitle = (
  actor: Pick<Actor, 'name' | 'username' | 'domain'>
): string => {
  const handle = `@${actor.username}@${actor.domain}`
  const displayName = actor.name?.trim()
  return displayName ? `${displayName} (${handle})` : handle
}

/**
 * A local profile that may appear in anonymous link previews: the repo's
 * `isPublicLocalProfile` check, plus not awaiting approval. A moved account
 * counts: its page and posts are still there for everyone.
 */
export const isPublicLocalPreviewActor = (
  actor: Actor | null | undefined
): actor is Actor =>
  Boolean(
    actor &&
    isPublicLocalProfile({ ...actor, movedTo: undefined }) &&
    !isActorApprovalPending(actor)
  )

/**
 * Resolves an actor's avatar URL to an absolute public URL. Local stored media
 * paths are re-based onto `baseUrl` so a paid domain names itself rather than
 * the primary host.
 */
export const toPublicAvatarUrl = (
  iconUrl: string | null | undefined,
  baseUrl: string
): string | null => {
  const trimmed = iconUrl?.trim()
  if (!trimmed) return null

  try {
    const mediaPath = getMediaPathFromFileUrl(
      trimmed,
      getServedHostConfig(getConfig())
    )
    if (mediaPath) {
      return `${baseUrl.replace(/\/+$/, '')}/api/v1/files/${mediaPath}`
    }
  } catch {
    // Fall through to absolute URL validation below.
  }

  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : null
  } catch {
    return null
  }
}

interface PublicStatusFilterVerdict {
  hidden: boolean
  blurred: boolean
}

/**
 * The instance-wide server filters that match a post for an anonymous reader of
 * its page: `getActiveFilters` with no viewer reads only server filters, in the
 * `thread` context a status detail view uses. Per-account filters are never
 * read here, because there is no account.
 */
export const getServerFilterVerdictForPublicStatus = async (
  database: Database,
  status: Status
): Promise<PublicStatusFilterVerdict> => {
  const filters = await getActiveFilters(database, undefined, 'thread')
  const matches = applyFiltersToStatus(status, filters)
  return {
    hidden: matches.some(
      (match) =>
        match.filter.filter_action === 'hide' ||
        match.filter.filter_action === 'warn'
    ),
    blurred: matches.some((match) => match.filter.filter_action === 'blur')
  }
}

export interface PublicLocalStatusPreviewContext {
  actualStatus: EditableStatus
  author: Actor
  hasContentWarning: boolean
  isSensitive: boolean
}

/**
 * Single signed-out visibility & moderation check shared by the status page's
 * `generateMetadata` and `GET /api/v1/statuses/[id]/preview-image/[attachmentId]`.
 *
 * Returns null unless the status (and boosted original, for an Announce) is a
 * local publicly readable post (public or unlisted, never Bluesky), authored by
 * an active public local profile, and not hidden by any active server filter.
 */
export const getPublicLocalStatusPreviewContext = async (
  database: Database,
  status: Status
): Promise<PublicLocalStatusPreviewContext | null> => {
  if (!isStatusPubliclyReadable(status)) return null

  const actualStatus = getOriginalStatus(status)
  if (!status.isLocalActor || !actualStatus.isLocalActor) return null

  const author = await database.getActorFromId({ id: actualStatus.actorId })
  if (!isPublicLocalPreviewActor(author)) return null

  if (
    status.type === StatusType.enum.Announce &&
    status.actorId !== actualStatus.actorId
  ) {
    const announcer = await database.getActorFromId({ id: status.actorId })
    if (!isPublicLocalPreviewActor(announcer)) return null
  }

  const filterVerdict = await getServerFilterVerdictForPublicStatus(
    database,
    status
  )
  if (filterVerdict.hidden) return null

  const hasContentWarning = Boolean(actualStatus.summary?.trim())
  const isSensitive =
    Boolean(actualStatus.sensitive) ||
    Boolean(author.sensitizedAt) ||
    filterVerdict.blurred

  return {
    actualStatus,
    author,
    hasContentWarning,
    isSensitive
  }
}

/**
 * Stored media URL for a single attachment's preview image: the image URL for a
 * photo or route map, or the stored thumbnail URL for a video. Null for audio,
 * raw fitness files, or videos without a stored thumbnail.
 */
export const getAttachmentPreviewSourceUrl = (
  attachment: Attachment
): string | null => {
  const mediaType = attachment.mediaType.toLowerCase()
  if (
    !mediaType ||
    isFitnessAttachment({
      mediaType,
      url: attachment.url,
      name: attachment.name
    })
  ) {
    return null
  }
  if (mediaType.startsWith('image/')) {
    return attachment.url.trim() || null
  }
  if (mediaType.startsWith('video/')) {
    return attachment.thumbnailUrl?.trim() || null
  }
  return null
}

export type SelectedPreviewAttachment =
  | { kind: 'photo'; attachment: Attachment }
  | { kind: 'route-map'; attachment: Attachment }
  | { kind: 'video-thumbnail'; attachment: Attachment }

/**
 * Picks the visual attachment for a local post's link preview:
 * 1. First non-map photo (so a ride/run with photos shows its photo, not the map)
 * 2. Route map (`isRouteMap`) when there are no photos
 * 3. First attachment's stored video thumbnail when there are no photos/map and
 *    the first attachment is a video with a thumbnail
 */
export const selectPreviewAttachment = (
  actualStatus: EditableStatus
): SelectedPreviewAttachment | null => {
  const attachments = (actualStatus.attachments ?? []).filter(
    (attachment) =>
      !isFitnessAttachment({
        mediaType: attachment.mediaType,
        url: attachment.url,
        name: attachment.name
      })
  )
  if (attachments.length === 0) return null

  const firstPhoto = attachments.find(
    (attachment) =>
      !attachment.isRouteMap &&
      attachment.mediaType.toLowerCase().startsWith('image/')
  )
  if (firstPhoto) return { kind: 'photo', attachment: firstPhoto }

  const routeMap = attachments.find(
    (attachment) =>
      Boolean(attachment.isRouteMap) &&
      attachment.mediaType.toLowerCase().startsWith('image/')
  )
  if (routeMap) return { kind: 'route-map', attachment: routeMap }

  const firstAttachment = attachments[0]
  if (
    firstAttachment.mediaType.toLowerCase().startsWith('video/') &&
    firstAttachment.thumbnailUrl?.trim()
  ) {
    return { kind: 'video-thumbnail', attachment: firstAttachment }
  }

  return null
}

export const getStatusPreviewSegment = (actualStatus: EditableStatus): string =>
  actualStatus.publicId || getHashFromString(actualStatus.url)

export const buildPreviewImageUrl = (
  baseUrl: string,
  actualStatus: EditableStatus,
  attachmentId: string
): string => {
  const origin = baseUrl.replace(/\/+$/, '')
  const segment = getStatusPreviewSegment(actualStatus)
  return `${origin}/api/v1/statuses/${encodeURIComponent(segment)}/preview-image/${encodeURIComponent(attachmentId)}`
}

export const getLocalAttachmentMediaPath = (
  sourceUrl: string | null
): string | null => {
  if (!sourceUrl) return null
  try {
    return getMediaPathFromFileUrl(sourceUrl, getServedHostConfig(getConfig()))
  } catch {
    return null
  }
}

export interface BuildLocalStatusPreviewMetadataParams {
  context: PublicLocalStatusPreviewContext
  siteName: string
  baseUrl: string
  pageUrl: string
  host: string
  fallbackDescription: string
  selectedAttachment: SelectedPreviewAttachment | null
  thumbnailDimensions?: PreviewDimensions | null
  avatarDescription?: string | null
}

export const buildLocalStatusPreviewMetadata = ({
  context,
  siteName,
  baseUrl,
  pageUrl,
  host,
  fallbackDescription,
  selectedAttachment,
  thumbnailDimensions,
  avatarDescription
}: BuildLocalStatusPreviewMetadataParams): Pick<
  Metadata,
  'description' | 'openGraph' | 'twitter'
> => {
  const { actualStatus, author, hasContentWarning, isSensitive } = context
  const title = formatActorCardTitle(author)

  let description = fallbackDescription
  if (hasContentWarning) {
    const cleanWarning = htmlToPlainText(actualStatus.summary ?? '', {
      preserveEmojiAlt: true
    })
    if (cleanWarning) {
      description = truncatePreviewDescription(cleanWarning)
    }
  } else {
    const renderedHtml = processStatusTextContent(
      host,
      actualStatus.text ?? '',
      actualStatus.tags ?? [],
      true,
      { convertEmojis: false }
    )
    const cleanText = htmlToPlainText(renderedHtml, { preserveEmojiAlt: true })
    if (cleanText) {
      description = truncatePreviewDescription(cleanText)
    } else if (!isSensitive && selectedAttachment?.attachment.name?.trim()) {
      description = truncatePreviewDescription(
        selectedAttachment.attachment.name
      )
    }
  }

  let cardType: 'summary' | 'summary_large_image' = 'summary'
  let images:
    | {
        url: string
        width?: number
        height?: number
        type?: string
        alt?: string
      }[]
    | undefined

  if (!hasContentWarning) {
    const mediaPath =
      !isSensitive && selectedAttachment
        ? getLocalAttachmentMediaPath(
            getAttachmentPreviewSourceUrl(selectedAttachment.attachment)
          )
        : null

    if (selectedAttachment && mediaPath) {
      const { attachment, kind } = selectedAttachment
      const alt = attachment.name?.trim() || undefined
      const rawDimensions =
        kind === 'video-thumbnail'
          ? thumbnailDimensions
          : typeof attachment.width === 'number' &&
              attachment.width > 0 &&
              typeof attachment.height === 'number' &&
              attachment.height > 0
            ? { width: attachment.width, height: attachment.height }
            : null
      const fitted = rawDimensions
        ? fitPreviewDimensions(rawDimensions.width, rawDimensions.height)
        : null

      cardType = 'summary_large_image'
      images = [
        {
          url: buildPreviewImageUrl(baseUrl, actualStatus, attachment.id),
          ...(fitted ? { width: fitted.width, height: fitted.height } : {}),
          type: 'image/jpeg',
          ...(alt ? { alt } : {})
        }
      ]
    } else {
      const avatarUrl = toPublicAvatarUrl(author.iconUrl, baseUrl)
      if (avatarUrl) {
        const alt = avatarDescription?.trim() || undefined
        images = [{ url: avatarUrl, ...(alt ? { alt } : {}) }]
      }
    }
  }

  const publishedTime =
    typeof actualStatus.createdAt === 'number' &&
    Number.isFinite(actualStatus.createdAt)
      ? new Date(actualStatus.createdAt).toISOString()
      : undefined

  return {
    description,
    openGraph: {
      type: 'article',
      title,
      description,
      siteName: siteName.trim() || undefined,
      url: pageUrl,
      ...(publishedTime ? { publishedTime } : {}),
      ...(images ? { images } : {})
    },
    twitter: {
      card: cardType,
      title,
      description,
      ...(images ? { images } : {})
    }
  }
}

export interface BuildLocalProfilePreviewMetadataParams {
  actor: Actor
  siteName: string
  baseUrl: string
  avatarDescription?: string | null
}

export const buildLocalProfilePreviewMetadata = ({
  actor,
  siteName,
  baseUrl,
  avatarDescription
}: BuildLocalProfilePreviewMetadataParams): Pick<
  Metadata,
  'description' | 'openGraph' | 'twitter'
> => {
  const title = formatActorCardTitle(actor)
  const cleanBio = actor.summary
    ? truncatePreviewDescription(
        htmlToPlainText(actor.summary, { preserveEmojiAlt: true })
      )
    : undefined
  const description = cleanBio || undefined
  const pageUrl = `${baseUrl.replace(/\/+$/, '')}/@${actor.username}@${actor.domain}`

  const avatarUrl = toPublicAvatarUrl(actor.iconUrl, baseUrl)
  const alt = avatarDescription?.trim() || undefined
  const images = avatarUrl
    ? [{ url: avatarUrl, ...(alt ? { alt } : {}) }]
    : undefined

  return {
    ...(description ? { description } : {}),
    openGraph: {
      type: 'profile',
      username: actor.username,
      title,
      ...(description ? { description } : {}),
      siteName: siteName.trim() || undefined,
      url: pageUrl,
      ...(images ? { images } : {})
    },
    twitter: {
      card: 'summary',
      title,
      ...(description ? { description } : {}),
      ...(images ? { images } : {})
    }
  }
}
