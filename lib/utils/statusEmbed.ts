import type { Status } from '@/lib/types/domain/status'
import { buildStatusDetailPath } from '@/lib/utils/buildStatusDetailPath'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

// The class embed.js looks for, and the attribute naming the card to frame.
export const STATUS_EMBED_CLASS = 'activities-embed'
export const STATUS_EMBED_URL_ATTRIBUTE = 'data-embed-url'
// The message the embed page posts to its parent with its height.
export const STATUS_EMBED_HEIGHT_MESSAGE = 'activities-embed:height'

export interface StatusEmbedLinks {
  /** The post's page, `https://<domain>/@<user>/<id>`. */
  statusUrl: string
  /** The card embed.js frames, `https://<domain>/embed/@<user>/<id>`. */
  embedUrl: string
  /** The script, on the same origin as the card. */
  scriptUrl: string
  /** The author's display name, else their username. */
  authorName: string
}

/**
 * The links an embed of a local post uses. Everything sits on the author's own
 * domain (a server can serve several), and the post segment is the one the
 * canonical status page uses (`buildStatusDetailPath`): the publicId, else the
 * url hash, so the hash function is injected as it is there (node's digest on
 * the server, the pure-JS one in the browser). Null for a post with no author
 * to name.
 */
export const buildStatusEmbedLinks = (
  status: Status,
  getUrlHash: (url: string) => string
): StatusEmbedLinks | null => {
  const actualStatus = getActualStatus(status)
  const actor = actualStatus.actor
  if (!actor) return null
  const detailPath = buildStatusDetailPath(actualStatus, getUrlHash)
  if (!detailPath) return null
  // `/@user@domain/<segment>`: only the last segment is kept, and the bare
  // `/@user` form names the actor on its own domain.
  const segment = detailPath.slice(detailPath.lastIndexOf('/') + 1)
  if (!segment) return null

  const protocol = actor.domain.startsWith('localhost') ? 'http' : 'https'
  const origin = `${protocol}://${actor.domain}`
  const user = `@${encodeURIComponent(actor.username)}`
  return {
    statusUrl: `${origin}/${user}/${segment}`,
    embedUrl: `${origin}/embed/${user}/${segment}`,
    scriptUrl: `${origin}/embed.js`,
    authorName: actor.name || actor.username
  }
}

/**
 * The snippet a site pastes: a blockquote that links to the post (what a
 * reader sees without the script) and the script that swaps it for the card.
 * Every value is escaped: the author's name is theirs to choose.
 */
export const buildStatusEmbedCode = ({
  statusUrl,
  embedUrl,
  scriptUrl,
  authorName
}: StatusEmbedLinks): string =>
  `<blockquote class="${STATUS_EMBED_CLASS}" ${STATUS_EMBED_URL_ATTRIBUTE}="${escapeHtml(embedUrl)}"><a href="${escapeHtml(statusUrl)}">Post by ${escapeHtml(authorName)}</a></blockquote><script src="${escapeHtml(scriptUrl)}" async></script>`
