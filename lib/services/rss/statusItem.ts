import { buildBaseURL } from '@/lib/config'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'

import type { RssItem, RssMedia, RssMedium } from './renderRss'

export type RssStatus = StatusNote | StatusPoll

// Only absolute web URLs go into a feed: a reader resolves nothing against
// this server, and no other scheme belongs in a link or an enclosure.
export const getWebUrl = (value: string | null | undefined): string | null => {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : null
  } catch {
    return null
  }
}

const getMedium = (attachment: Attachment): RssMedium => {
  // Mastodon names a gifv `image`.
  if (attachment.playbackType === 'gifv') return 'image'
  if (attachment.mediaType.startsWith('image/')) return 'image'
  if (attachment.mediaType.startsWith('video/')) return 'video'
  if (attachment.mediaType.startsWith('audio/')) return 'audio'
  return 'document'
}

const getMedia = (status: RssStatus, adult: boolean): RssMedia[] =>
  status.attachments.flatMap((attachment) => {
    const url = getWebUrl(attachment.url)
    if (!url) return []
    const thumbnailUrl = getWebUrl(attachment.thumbnailUrl) ?? undefined
    return [
      {
        url,
        type: attachment.mediaType,
        medium: getMedium(attachment),
        description: attachment.name?.trim() || undefined,
        width: attachment.width || undefined,
        height: attachment.height || undefined,
        thumbnailUrl,
        adult
      }
    ]
  })

// A relative `href`/`src` in a description is dead in a reader, which resolves
// nothing against this server: a post stored before hashtag links became
// absolute carries `/tags/<tag>`, and sanitizeText lets a schemeless URL
// through. Each one is
// resolved against `baseUrl` (no trailing slash). An absolute URL (any scheme)
// is left alone, and so is a protocol-relative `//host/…`, which already names
// another origin. String concatenation rather than `new URL`, so an attribute's
// HTML entities (`&amp;`) pass through as they are.
const ABSOLUTE_URL = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/
const URL_ATTRIBUTE = /(\s(?:href|src)=)(?:"([^"]*)"|'([^']*)')/g

export const absolutizeRelativeUrls = (html: string, baseUrl: string) =>
  html.replace(
    URL_ATTRIBUTE,
    (
      match,
      attribute: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? ''
      if (!value || ABSOLUTE_URL.test(value)) return match
      const quote = doubleQuoted === undefined ? "'" : '"'
      const separator = value.startsWith('/') ? '' : '/'
      return `${attribute}${quote}${baseUrl}${separator}${value}${quote}`
    }
  )

// A post with a content warning shows only the warning, the way Mastodon's
// feeds did: a reader has no click-to-reveal, so the content stays on the
// post's page.
const getDescriptionHtml = (status: RssStatus, host: string) => {
  const contentWarning = status.summary?.trim()
  if (contentWarning) return `<p>${escapeHtml(contentWarning)}</p>`

  const content = processStatusTextContent(
    host,
    status.text,
    status.tags,
    status.isLocalActor
  )
  if (status.type !== StatusType.enum.Poll || status.choices.length === 0) {
    return content
  }
  const options = status.choices
    .map((choice) => escapeHtml(choice.title))
    .join('<br>')
  return `${content}<p>${options}</p>`
}

export const getHashtagCategories = (status: RssStatus): string[] => [
  ...new Set(
    status.tags
      .filter((tag) => tag.type === 'hashtag')
      .map((tag) => tag.name.replace(/^#+/, ''))
      .filter(Boolean)
  )
]

/**
 * One feed item for a status. `host` is the domain its Markdown links are
 * built on: the author's own domain. Returns null for a status with no web
 * address to link to.
 */
export const getStatusRssItem = (
  status: RssStatus,
  {
    host,
    title,
    descriptionPrefixHtml = ''
  }: { host: string; title?: string; descriptionPrefixHtml?: string }
): RssItem | null => {
  const link = getWebUrl(status.url) ?? getWebUrl(status.id)
  if (!link) return null
  const adult = Boolean(status.sensitive || status.summary?.trim())
  return {
    guid: link,
    link,
    title,
    pubDate: status.createdAt,
    descriptionHtml: absolutizeRelativeUrls(
      `${descriptionPrefixHtml}${getDescriptionHtml(status, host)}`,
      buildBaseURL(host)
    ),
    media: getMedia(status, adult),
    categories: getHashtagCategories(status)
  }
}
