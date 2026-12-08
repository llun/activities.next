import 'server-only'

import type { Status } from '@/lib/types/domain/status'
import type { Tag } from '@/lib/types/domain/tag'
import { convertEmojisToImages } from '@/lib/utils/text/convertEmojisToImages'
import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import {
  sanitizeText,
  sanitizeTrustedStatusText
} from '@/lib/utils/text/sanitizeText'

export { getActualStatus }

/**
 * Core text-processing pipeline shared by the rendered Post and the composer
 * live preview, so custom emoji (and markdown/sanitization) render identically
 * in both. Exposed separately from `processStatusText` so callers that have a
 * raw text + tag list (e.g. the postbox preview) can reuse the exact same
 * pipeline instead of introducing a second rendering path.
 */
export interface ProcessStatusTextOptions {
  convertEmojis?: boolean
}

export const processStatusTextContent = (
  host: string,
  text: string,
  tags: Tag[],
  isLocalActor: boolean,
  options?: ProcessStatusTextOptions
) => {
  const convertEmojis = options?.convertEmojis ?? true
  const html = isLocalActor ? convertMarkdownText(host)(text) : text
  const sanitized = sanitizeText(html)
  const withEmojis = convertEmojis
    ? sanitizeTrustedStatusText(convertEmojisToImages(sanitized, tags))
    : sanitized
  return withEmojis.trim()
}

/**
 * Two-pass sanitization + custom-emoji substitution for HTML fragments that
 * do not go through Markdown conversion (actor bios and profile fields).
 */
export const sanitizeHtmlWithEmojis = (
  html: string,
  tags: Pick<Tag, 'type' | 'name' | 'value'>[] = []
): string => {
  const sanitized = sanitizeText(html)
  if (tags.length === 0) return sanitized
  return sanitizeTrustedStatusText(convertEmojisToImages(sanitized, tags))
}

export const processStatusText = (
  host: string,
  status: Status,
  options?: ProcessStatusTextOptions
) => {
  const actualStatus = getActualStatus(status)

  return processStatusTextContent(
    host,
    actualStatus.text,
    actualStatus.tags,
    actualStatus.isLocalActor,
    options
  )
}
