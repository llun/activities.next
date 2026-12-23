import { z } from 'zod'

import {
  decodePathParam,
  resolveStatusFromPath
} from '@/app/(timeline)/[actor]/[status]/resolveStatusFromPath'
import { statusMatchesPathActor } from '@/app/(timeline)/[actor]/[status]/statusPathActor'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServedDomains } from '@/lib/services/auth/servedDomains'
import { resolveDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import {
  getNamedBaseURL,
  getNamedHost
} from '@/lib/services/domains/visitedHost'
import { isPublicLocalProfile } from '@/lib/services/fediverseCreator/metadata'
import { headerHost } from '@/lib/services/guards/headerHost'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import { getMention, getMentionFromActorID } from '@/lib/types/domain/actor'
import { getOriginalStatus } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError, apiResponse, defaultOptions } from '@/lib/utils/response'
import {
  buildStatusEmbedCode,
  buildStatusEmbedLinks
} from '@/lib/utils/statusEmbed'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

const DEFAULT_WIDTH = 400
// The height embed.js gives a card's frame before the card reports its own.
const DEFAULT_EMBED_HEIGHT = 320
const CACHE_AGE_SECONDS = 86400

const OEmbedQuery = z.object({
  url: z.string().min(1),
  maxwidth: z.coerce.number().int().positive().optional(),
  maxheight: z.coerce.number().int().positive().optional()
})

interface StatusPageTarget {
  actorParam: string
  statusParam: string
  pageUrl: URL
}

// Accepts the public status page URL forms this server serves:
// /@user/<status> and /@user@domain/<status> on the configured host or a
// trusted host. Segments may be percent-encoded (the discovery link emits
// them encoded); <status> may be a short id, a full remote status URL, or a
// 64-hex url hash — exactly the inputs resolveStatusFromPath handles.
const parseStatusPageUrl = (
  rawUrl: string,
  servedDomains: ReadonlySet<string>
): StatusPageTarget | null => {
  let pageUrl: URL
  try {
    pageUrl = new URL(rawUrl)
  } catch {
    return null
  }

  if (pageUrl.protocol !== 'https:' && pageUrl.protocol !== 'http:') {
    return null
  }
  if (!servedDomains.has(pageUrl.hostname)) return null

  const segments = pageUrl.pathname.split('/').filter(Boolean)
  if (segments.length !== 2) return null

  const actorSegment = decodePathParam(segments[0])
  if (!actorSegment.startsWith('@')) return null

  // Single-@ form (/@user/<status>): the proxy serves it on the request host,
  // so qualify the username with the page URL's host.
  const actorParam =
    actorSegment.split('@').length === 3
      ? actorSegment
      : `${actorSegment}@${pageUrl.host}`

  return { actorParam, statusParam: segments[1], pageUrl }
}

// https://docs.joinmastodon.org/methods/oembed/
// Public, unauthenticated oEmbed provider for public status pages. Unknown
// URLs, URLs on foreign hosts, and non-distributable (not public/unlisted)
// statuses all return 404, and lookups never trigger federation fetches.
export const GET = traceApiRoute('getOEmbed', async (req) => {
  const database = getDatabase()
  if (!database) return apiCorsError(req, CORS_HEADERS, 500)

  const query = OEmbedQuery.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries())
  )
  if (!query.success) return apiCorsError(req, CORS_HEADERS, 400)

  // A paid domain answers in its own name. Resolved first: it refreshes the
  // served domains the URL is checked against.
  const provider = await resolveDomainIdentity(
    database,
    headerHost(req.headers)
  )
  const config = getConfig()
  const servedDomains = new Set(
    getServedDomains(getServedHostConfig(config)).map((served) => served.domain)
  )
  const target = parseStatusPageUrl(query.data.url, servedDomains)
  if (!target) return apiCorsError(req, CORS_HEADERS, 404)

  const resolved = await resolveStatusFromPath({
    database,
    actorParam: target.actorParam,
    statusParam: target.statusParam
  })
  const status = resolved?.status
  if (!status || !resolved || !isStatusPubliclyReadable(status)) {
    return apiCorsError(req, CORS_HEADERS, 404)
  }
  // A status may only be embedded under the actor its path names, so a local
  // handle is never paired with foreign content.
  if (
    !(await statusMatchesPathActor({
      database,
      status,
      pathActor: resolved.pathActor
    }))
  ) {
    return apiCorsError(req, CORS_HEADERS, 404)
  }

  // For a boost page, embed the boosted status — matching what the page shows.
  const displayStatus = getOriginalStatus(status)
  // A post hosted here is only embedded while its author is a profile anyone
  // may be shown (not suspended, disabled, unconfirmed, deleting or moved),
  // the same rule the embed card itself answers 404 on.
  if (displayStatus.isLocalActor) {
    const localAuthor = await database.getActorFromId({
      id: displayStatus.actorId
    })
    if (!isPublicLocalProfile(localAuthor)) {
      return apiCorsError(req, CORS_HEADERS, 404)
    }
  }
  const author = displayStatus.actor
  const authorHandle = author
    ? getMention(author, true)
    : getMentionFromActorID(displayStatus.actorId, true)
  const authorName = author?.name || authorHandle
  const authorUrl = author
    ? `https://${author.domain}/${getMention(author)}`
    : displayStatus.actorId
  const excerpt = htmlToPlainText(displayStatus.text)
  const width = query.data.maxwidth ?? DEFAULT_WIDTH

  // A post hosted here gets the embed card: the same blockquote + embed.js
  // snippet the post menu's "Embed post" copies, which swaps itself for an
  // iframe of /embed/@user/<id>. A remote post has no card here (the embed
  // page serves local posts only), so it keeps the static blockquote.
  const embedLinks = displayStatus.isLocalActor
    ? buildStatusEmbedLinks(displayStatus, getHashFromString)
    : null
  const html = embedLinks
    ? buildStatusEmbedCode(embedLinks)
    : `<blockquote class="activities-next-embed"><p>${escapeHtml(excerpt)}</p>&mdash; ${escapeHtml(authorName)} (<a href="${escapeHtml(target.pageUrl.href)}">${escapeHtml(authorHandle)}</a>)</blockquote>`
  // oEmbed's `rich` type asks for a height. The card sizes its own frame once
  // it loads (embed.js), so this is the frame's starting height, within
  // maxheight; the static blockquote has none to give.
  const height = embedLinks
    ? Math.min(
        query.data.maxheight ?? DEFAULT_EMBED_HEIGHT,
        DEFAULT_EMBED_HEIGHT
      )
    : (query.data.maxheight ?? null)

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: {
      type: 'rich',
      version: '1.0',
      title: `New status by ${authorName}`,
      author_name: authorName,
      author_url: authorUrl,
      provider_name: getNamedHost(provider),
      provider_url: getNamedBaseURL(provider),
      cache_age: CACHE_AGE_SECONDS,
      html,
      width,
      height
    }
  })
})
