import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import { SanitizedBody } from '@/lib/services/email/layout/blocks'
import { EditableStatus } from '@/lib/types/domain/status'
import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'
import { sanitizeText } from '@/lib/utils/text/sanitizeText'

// Rewrites root-relative hrefs to absolute ones. A mail client has no origin to
// resolve them against, so `/tags/x` is simply a dead link in an inbox.
//
// convertMarkdownText links hashtags absolutely on the author's own domain, but
// a post stored before it did — every local hashtag was written as
// `<a href="/tags/foo" …>` — still carries the relative one. sanitizeText also
// permits a schemeless href on the remote path, so both pipelines need this.
//
// Only `href="/…"` is rewritten, never `href="//…"` — a protocol-relative URL
// points at another origin entirely and must not be silently re-homed.
const absolutizeLinks = (html: string, brand?: EmailBrand): string =>
  html.replace(
    /(\s(?:href|src)=")\/(?!\/)/g,
    (_match, attribute: string) => `${attribute}${brandBaseURL(brand)}/`
  )

/**
 * Render a status body for an email: HTML through the same sanitize/markdown
 * pipeline the web UI uses, plus the plain-text twin derived from it.
 *
 * The text side is derived rather than hand-written because the source is
 * already HTML — the previous templates printed `status.text` raw into the text
 * part, which for a remote actor meant a wall of markup.
 */
export const getStatusBody = (
  status: EditableStatus,
  brand?: EmailBrand
): SanitizedBody => {
  // Markdown for a local author, then sanitize ALWAYS — the same order as
  // processStatusTextContent, which is what the web UI renders through.
  //
  // These must not become an either/or. `marked` has shipped no sanitizer since
  // v5, so running only the markdown step lets a local author put raw HTML
  // straight into another user's inbox: a tracking pixel (read receipt plus IP),
  // a <style> block that hides the real card, or arbitrary anchor markup for
  // phishing. `quote()` emits this value unescaped, so sanitizing here is the
  // only thing standing between a post body and the recipient's mail client.
  const rendered = status.isLocalActor
    ? convertMarkdownText(brandHost(brand))(status.text)
    : status.text
  // Absolutize after sanitizing, so only hrefs that survived it are rewritten.
  const html = absolutizeLinks(sanitizeText(rendered), brand)
  return { html, text: htmlToPlainText(html) }
}

// Deliberately stops where the web pipeline continues: processStatusTextContent
// also runs convertEmojisToImages and sanitizeTrustedStatusText. Custom emoji
// therefore stay as literal `:shortcode:` text in an email rather than becoming
// <img> tags — which is the better degradation, since mail clients block remote
// images by default and a row of broken-image icons reads worse than the
// shortcode. Everything else the renderer emits survives unchanged: hashtag and
// mention links keep their class/rel, headings and images are dropped to text
// exactly as they are on the web, because both paths share sanitizeText.
