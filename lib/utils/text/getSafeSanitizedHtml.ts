import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

/**
 * Returns pre-sanitized HTML when present (including `''` when sanitization
 * stripped all markup). When `sanitizedHtml` is absent (for example, an
 * unhydrated test fixture or a stale cached record), falls back to escaped
 * plain text so raw stored HTML is never injected into the DOM.
 */
export const getSafeSanitizedHtml = (
  sanitizedHtml: string | undefined,
  fallbackText?: string | null
): string => {
  if (typeof sanitizedHtml === 'string') return sanitizedHtml
  if (!fallbackText) return ''
  return escapeHtml(htmlToPlainText(fallbackText))
}
