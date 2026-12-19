import { getActivityPresentation } from '@/lib/services/fitness-files/activityPresentation'
import { isFitnessAttachment } from '@/lib/types/domain/attachment'
import type { EditableStatus } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import {
  formatFitnessDistance,
  formatFitnessDuration
} from '@/lib/utils/fitness'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'

interface BuildStatusJsonLdInput {
  actualStatus: EditableStatus
  statusUrl: string
  authorUrl: string
  authorFallbackName: string
  baseUrl: string
  host: string
  isFitnessCompleted: boolean
}

interface VideoObjectJsonLd {
  '@type': 'VideoObject'
  name: string
  contentUrl: string
  thumbnailUrl: string
  uploadDate: string
}

const toIsoDate = (value: number | null | undefined): string | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const toPublicHttpUrl = (
  rawUrl: string | null | undefined,
  baseUrl: string,
  allowRelativeToBase: boolean
): string | null => {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return null
  try {
    const resolved =
      allowRelativeToBase &&
      trimmed.startsWith('/') &&
      !trimmed.startsWith('//')
        ? new URL(trimmed, baseUrl)
        : new URL(trimmed)
    return resolved.protocol === 'https:' || resolved.protocol === 'http:'
      ? resolved.toString()
      : null
  } catch {
    return null
  }
}

export const buildStatusJsonLd = ({
  actualStatus,
  statusUrl,
  authorUrl,
  authorFallbackName,
  baseUrl,
  host,
  isFitnessCompleted
}: BuildStatusJsonLdInput): Record<string, unknown> | null => {
  const publishedDate = toIsoDate(actualStatus.createdAt)
  if (!publishedDate) return null

  const author = actualStatus.actor
    ? {
        '@type': 'Person',
        name:
          actualStatus.actor.name?.trim() ||
          actualStatus.actor.username ||
          authorFallbackName,
        url: authorUrl
      }
    : {
        '@type': 'Person',
        name: authorFallbackName,
        url: authorUrl
      }

  const rawSummary = actualStatus.summary?.trim() ?? ''
  const hasContentWarning = rawSummary.length > 0
  const cleanSummary = hasContentWarning
    ? htmlToPlainText(rawSummary, { preserveEmojiAlt: true }).trim()
    : ''
  const hideMedia = hasContentWarning || Boolean(actualStatus.sensitive)

  const fitnessSummary =
    !hasContentWarning &&
    isFitnessCompleted &&
    actualStatus.type === StatusType.enum.Note
      ? actualStatus.fitness
      : undefined

  let textValue = ''
  if (hasContentWarning) {
    textValue = cleanSummary
  } else {
    const renderedBodyHtml = processStatusTextContent(
      host,
      actualStatus.text ?? '',
      actualStatus.tags ?? [],
      Boolean(actualStatus.isLocalActor),
      { convertEmojis: false }
    )
    const bodyText = htmlToPlainText(renderedBodyHtml, {
      preserveEmojiAlt: true
    })
    const pollChoicesText =
      actualStatus.type === StatusType.enum.Poll
        ? (actualStatus.choices ?? [])
            .map((choice) =>
              htmlToPlainText(choice.title, { preserveEmojiAlt: true })
            )
            .filter(Boolean)
            .join('\n')
        : ''
    const combinedBody = [bodyText, pollChoicesText].filter(Boolean).join('\n')

    if (combinedBody) {
      textValue = combinedBody
    } else if (fitnessSummary) {
      textValue = [
        getActivityPresentation(fitnessSummary.activityType).label,
        formatFitnessDistance(fitnessSummary.totalDistanceMeters),
        formatFitnessDuration(fitnessSummary.totalDurationSeconds)
      ]
        .filter((part): part is string => Boolean(part))
        .join(' · ')
    }
  }

  const imageUrls: string[] = []
  const seenImages = new Set<string>()
  const videos: VideoObjectJsonLd[] = []
  let firstMediaAlt = ''

  const allowRelativeMediaUrls = actualStatus.isLocalActor !== false

  if (!hideMedia) {
    for (const attachment of actualStatus.attachments ?? []) {
      const mediaType =
        typeof attachment.mediaType === 'string'
          ? attachment.mediaType.toLowerCase()
          : ''
      const rawUrl = typeof attachment.url === 'string' ? attachment.url : ''
      const rawName = typeof attachment.name === 'string' ? attachment.name : ''
      if (
        !mediaType ||
        !rawUrl ||
        isFitnessAttachment({
          mediaType,
          url: rawUrl,
          name: rawName
        })
      ) {
        continue
      }
      const isVideo = mediaType.startsWith('video/')
      const isImage = !isVideo && mediaType.startsWith('image/')
      const alt = rawName.trim()

      if (isImage) {
        const imageUrl = toPublicHttpUrl(
          rawUrl,
          baseUrl,
          allowRelativeMediaUrls
        )
        if (!imageUrl) continue
        if (!firstMediaAlt && alt) {
          firstMediaAlt = alt
        }
        if (!seenImages.has(imageUrl)) {
          seenImages.add(imageUrl)
          imageUrls.push(imageUrl)
        }
      } else if (isVideo) {
        const contentUrl = toPublicHttpUrl(
          rawUrl,
          baseUrl,
          allowRelativeMediaUrls
        )
        // Google Search Console requires thumbnailUrl, name, and uploadDate on
        // every VideoObject; skip videos lacking a thumbnail rather than trading
        // a Discussion forum error for a Video structured data error.
        const thumbnailUrl = toPublicHttpUrl(
          attachment.thumbnailUrl,
          baseUrl,
          allowRelativeMediaUrls
        )
        if (!contentUrl || !thumbnailUrl) continue
        if (!firstMediaAlt && alt) {
          firstMediaAlt = alt
        }
        videos.push({
          '@type': 'VideoObject',
          name: alt || textValue || `${author.name}'s video`,
          contentUrl,
          thumbnailUrl,
          uploadDate: toIsoDate(attachment.createdAt) ?? publishedDate
        })
      }
    }
  }

  // Google's Discussion forum / SocialMediaPosting structured data validator
  // requires at least one of `text`, `image`, or `video`.
  if (!textValue && imageUrls.length === 0 && videos.length === 0) {
    return null
  }

  const cleanDescription =
    textValue || firstMediaAlt || `Post by ${author.name}`

  return {
    '@context': 'https://schema.org',
    '@type': 'SocialMediaPosting',
    url: statusUrl,
    name:
      cleanSummary ||
      (fitnessSummary
        ? `${author.name}'s ${fitnessSummary.activityType || 'Activity'}`
        : cleanDescription),
    headline: cleanSummary || cleanDescription.slice(0, 110),
    description: cleanDescription,
    ...(textValue ? { text: textValue } : {}),
    ...(imageUrls.length === 1
      ? { image: imageUrls[0] }
      : imageUrls.length > 1
        ? { image: imageUrls }
        : {}),
    ...(videos.length === 1
      ? { video: videos[0] }
      : videos.length > 1
        ? { video: videos }
        : {}),
    datePublished: publishedDate,
    author,
    ...(fitnessSummary
      ? {
          about: {
            '@type': 'ExerciseAction',
            ...(fitnessSummary.activityType
              ? { exerciseType: fitnessSummary.activityType }
              : {}),
            ...(fitnessSummary.totalDistanceMeters &&
            fitnessSummary.totalDistanceMeters > 0
              ? {
                  distance: {
                    '@type': 'Distance',
                    name: `${(fitnessSummary.totalDistanceMeters / 1000).toFixed(2)} km`
                  }
                }
              : {})
          }
        }
      : {})
  }
}
