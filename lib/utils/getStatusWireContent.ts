import { addQuoteFallbackToContent } from '@/lib/activities/quoteNoteFields'
import { getConfig } from '@/lib/config'
import { getServedLinkDomain } from '@/lib/services/domains/localDomains'
import { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import { getServedAuthority } from '@/lib/utils/host'
import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'
import { withWebScheme } from '@/lib/utils/webScheme'

// A stored root-relative `href`/`src` — `/tags/x` as every status was written
// before those links became absolute — is dead on another server, so it is
// resolved against the author's own domain. `//host/…` names another origin
// already and is left alone.
const RELATIVE_ATTRIBUTE = /(\s(?:href|src)=")\/(?!\/)/g

const absolutizeRelativeAttributes = (html: string, baseURL: string) =>
  html.replace(RELATIVE_ATTRIBUTE, (_match, attribute: string) => {
    return `${attribute}${baseURL}/`
  })

/**
 * The domain the author's own links are built on: the domain their actor is
 * served on when this instance answers there, and the configured host
 * otherwise. A post by an author on another served domain must link to that
 * domain, as its ActivityPub tag hrefs already do.
 */
const getAuthorLinkDomain = (status: Status): string =>
  getServedLinkDomain(
    status.actor?.domain ?? getServedAuthority(status.actorId)
  ) ?? getConfig().host

/**
 * Builds the ActivityPub wire `content` HTML for a status across both inbox
 * delivery (`getNoteFromStatus`) and fetch/archive surfaces (`toActivityPubObject`).
 *
 * Local statuses store Markdown source in `text` (or HTML on polls and on
 * statuses imported from a Mastodon archive, which `convertMarkdownText` passes
 * through), while stored remote statuses hold HTML that is never sanitized on
 * write (only when read for display) and must not be run through Markdown.
 */
export const getStatusWireContent = (status: Status): string => {
  const actualStatus = getOriginalStatus(status)
  if (!actualStatus.isLocalActor) {
    return addQuoteFallbackToContent(actualStatus.text, actualStatus.quote)
  }
  const domain = getAuthorLinkDomain(actualStatus)
  const renderedText = absolutizeRelativeAttributes(
    convertMarkdownText(domain)(actualStatus.text),
    withWebScheme(domain)
  )
  return addQuoteFallbackToContent(renderedText, actualStatus.quote)
}
