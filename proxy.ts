import { NextRequest, NextResponse } from 'next/server'

import { getProxyHostConfig } from '@/lib/config/host'
import { getRateLimitedPage } from '@/lib/services/pageRateLimit/rateLimitedPage'
import { checkSignedOutPageLimit } from '@/lib/services/pageRateLimit/signedOutPageLimit'
import { acceptContainsContentTypes } from '@/lib/utils/acceptContainsContentTypes'
import {
  HOST_HEADER_NAMES,
  getHostHeaderValue,
  getTrustedHostRules,
  isHostTrustedByRules,
  normalizeHost,
  selectHeaderHost
} from '@/lib/utils/host'
// Direct sub-path import required: the barrel re-exports cors.ts which pulls
// @/lib/config (fs/path deps) into the middleware Edge Runtime bundle.
import {
  getContentSecurityPolicyHeader,
  getEmbedContentSecurityPolicyHeader,
  getMediaFileContentSecurityPolicyHeader
} from '@/lib/utils/http-headers/csp'
import { getStrictTransportSecurityHeader } from '@/lib/utils/http-headers/hsts'
import {
  LOCAL_HANDLE_REDIRECT_PATH_HEADER,
  LOCAL_HANDLE_REDIRECT_SEARCH_HEADER
} from '@/lib/utils/http-headers/localHandleRedirect'
import { getRssFeedRewrite } from '@/lib/utils/rssFeedPaths'

// Next buffers the body of every non-GET/HEAD request the proxy runs on, so the
// proxy and the route handler can both read it, and caps that buffer at
// `experimental.proxyClientMaxBodySize` (10 MB by default). Past the cap the
// handler silently receives a truncated body, which breaks every multipart
// upload larger than that. The proxy does nothing for an /api/* request except
// add the CSP header, so multipart /api/* requests skip it instead of raising
// the cap for everyone. Bare /api is always matched so its POST/PUT/PATCH/DELETE
// keep the proxy's 404/405 instead of falling through to the [actor] page; the
// GET-only /api/v1/files/* downloads are always matched so a multipart
// Content-Type cannot strip their CSP.
// Single-segment `/xrpc/<nsid>` (ATProto XRPC endpoints) skips the proxy
// unconditionally: XRPC procedures such as `uploadBlob` send raw binary bodies
// up to 50 MB (not multipart), responses are never HTML documents, and
// `getBlob` sets its own sandboxed CSP that the proxy must not overwrite. Bare
// `/xrpc` and multi-segment `/xrpc/a/b` stay matched so they keep the proxy's
// guards and security headers (and `app/xrpc/[[...nsid]]` catches bare `/xrpc`
// and multi-segment paths so `/xrpc` and `/xrpc/*` never fall through to page
// routes).
// The header value is matched case-sensitively as an anchored regex, hence the
// spelled-out character classes.
export const config = {
  matcher: [
    '/((?!(?:_next/static|_next/image)(?:/|$)|api/.|xrpc/[^/]+$|_share-target$|favicon\\.ico$|activities/_next(?:/|$)).*)',
    {
      source: '/api/:path+',
      missing: [
        {
          type: 'header',
          key: 'content-type',
          value:
            '\\s*[Mm][Uu][Ll][Tt][Ii][Pp][Aa][Rr][Tt]/[Ff][Oo][Rr][Mm]-[Dd][Aa][Tt][Aa].*'
        }
      ]
    },
    { source: '/api/v1/files/:path*' },
    // The Web Share Target fallback (app/%5Fshare-target/route.ts) never reads
    // its multipart body, so the proxy must not buffer it either.
    {
      source: '/_share-target',
      missing: [
        {
          type: 'header',
          key: 'content-type',
          value:
            '\\s*[Mm][Uu][Ll][Tt][Ii][Pp][Aa][Rr][Tt]/[Ff][Oo][Rr][Mm]-[Dd][Aa][Tt][Aa].*'
        }
      ]
    }
  ]
}

const MEDIA_FILE_ROUTE_PREFIX = '/api/v1/files/'
const PREVIEW_IMAGE_ROUTE_PATTERN =
  /^\/api\/v1\/statuses\/[^/]+\/preview-image\/[^/]+\/?$/

// The request header Next reads the nonce from, and the one the app reads it
// from (see app/layout.tsx and the status page). Next parses the request's
// `Content-Security-Policy` for `'nonce-<value>'` and tags its own scripts with
// it, so both headers carry the same value.
const NONCE_REQUEST_HEADER = 'x-nonce'
const CSP_HEADER_NAME = 'Content-Security-Policy'

// A fresh, unpredictable nonce per document request. Web Crypto is available in
// the Edge runtime (and in Node's test environment), and `btoa` is too, unlike
// Node's `Buffer`. 16 random bytes give 24 base64 characters, inside the CSP
// nonce grammar.
const generateNonce = (): string => {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

// Compared on a decoded, slash-collapsed form so an escaped or doubled
// separator cannot reach the files or preview-image routes while dodging their
// policy. Erring toward the sandboxed policy costs nothing on any other path.
const isMediaFileRoutePath = (pathname: string): boolean => {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // Keep the raw form; it is still compared below.
  }
  return [pathname, decoded].some((value) => {
    const collapsed = value.replace(/\/{2,}/g, '/')
    return (
      collapsed.startsWith(MEDIA_FILE_ROUTE_PREFIX) ||
      PREVIEW_IMAGE_ROUTE_PATTERN.test(collapsed)
    )
  })
}

const proxyHeaderHost = (headers: Headers): string => {
  return selectHeaderHost(headers, getProxyHostConfig())
}

// The header `selectHeaderHost` reads first, when it names a host the ENV does
// not trust. The proxy has no database, so it cannot tell an active Admin ›
// Served domains row from an unknown host; for those it hands the decision to the app
// (`/api/handle-redirect`) instead of rewriting onto the primary host. It never
// puts the value in a path or header itself.
const hasHostOutsideEnv = (headers: Headers): boolean => {
  for (const name of HOST_HEADER_NAMES) {
    const value = getHostHeaderValue(headers, name)
    if (!value) continue
    const normalized = normalizeHost(value, { allowWildcard: false })
    if (!normalized) continue
    return !isHostTrustedByRules(
      normalized,
      getTrustedHostRules(getProxyHostConfig())
    )
  }
  return false
}

const HANDLE_REDIRECT_PATH = '/api/handle-redirect'

// Private: a proxy cannot tell the card's 200 from its 404, and a Next page
// cannot set a header of its own, so no response here may enter a shared
// cache. Next replaces it with `no-store` when the render throws (a 5xx).
const STATUS_EMBED_CACHE_CONTROL = 'private, max-age=60'

// `/embed/@user/<id>` (the `@` may arrive percent-encoded). The heatmap embed
// under `/embed/heatmap/` is not a post card and keeps Next's own header.
// Case-sensitive, like the `/embed/` CSP check.
const isStatusEmbedPath = (pathname: string): boolean =>
  /^\/embed\/(?:@|%40)[^/]+\/[^/]+\/?$/.test(pathname)

// The CSP header for a path: the public embed widgets get `frame-ancestors *`,
// everything else `'none'`. The same value goes on the request (so Next applies
// the nonce) and on the response.
const getContentSecurityPolicyHeaderForPath = (
  pathname: string,
  nonce?: string
) =>
  pathname.startsWith('/embed/')
    ? getEmbedContentSecurityPolicyHeader(nonce)
    : getContentSecurityPolicyHeader(nonce)

const isXrpcPath = (pathname: string): boolean =>
  pathname === '/xrpc' || pathname.startsWith('/xrpc/')

// Matches percent-encoded, differently cased, duplicate-slashed, or trailing-dot
// spellings of `/xrpc` (e.g. `/%78rpc`, `/xrpc%2f...`, `/XRPC`, `/xrpc.`) that
// are not in the canonical `/xrpc` or `/xrpc/...` form so the proxy answers 404
// directly (plain, no HTML, no nonce) before routing can normalize them.
const isNonCanonicalXrpcPath = (pathname: string): boolean => {
  if (isXrpcPath(pathname)) return false
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // Keep the raw form so invalid percent-escapes on e.g. `/XRPC/%ZZ` are
    // still lowercased and slash-collapsed below.
  }
  const normalized = decoded.toLowerCase().replace(/\/{2,}/g, '/')
  return (
    normalized === '/xrpc' ||
    normalized === '/xrpc.' ||
    normalized.startsWith('/xrpc/')
  )
}

const isDecodablePath = (pathname: string): boolean => {
  try {
    decodeURIComponent(pathname)
    return true
  } catch {
    return false
  }
}

// The request headers every forwarded branch carries: the client-sent
// `x-activities-local-handle-*` pair is deleted on EVERY request the proxy
// runs on, so a value the client set itself never reaches the [actor] layout
// on a path the proxy does not rewrite (there it would 308 an
// attacker-chosen same-origin path). Only the branches that rewrite to the
// profile set the headers, through getProfileRequestHeaders below.
//
// A document request also carries the nonce and the CSP it belongs to, so Next
// tags its own scripts and the app can read the same value from `x-nonce`.
// On `/xrpc` and `/xrpc/*`, `next-action` is also stripped so a bare `POST
// /xrpc` with that header never reaches Next.js Server Action dispatch.
const forwardedRequestHeaders = (
  request: NextRequest,
  nonce: string | null
) => {
  const headers = new Headers(request.headers)
  headers.delete(LOCAL_HANDLE_REDIRECT_PATH_HEADER)
  headers.delete(LOCAL_HANDLE_REDIRECT_SEARCH_HEADER)
  // A client must never choose the nonce Next stamps on scripts.
  headers.delete(NONCE_REQUEST_HEADER)
  headers.delete(CSP_HEADER_NAME)
  if (isXrpcPath(request.nextUrl.pathname)) {
    headers.delete('next-action')
  }
  if (nonce) {
    headers.set(NONCE_REQUEST_HEADER, nonce)
    headers.set(
      CSP_HEADER_NAME,
      getContentSecurityPolicyHeaderForPath(request.nextUrl.pathname, nonce)
        .value
    )
  }
  return headers
}

// The request-header override a forwarding branch passes, or undefined when
// the request is forwarded untouched. Next applies the override by deleting
// every request header the override list does not name, so building one on
// every request (inbox POSTs, uploads, every page view) rebuilds the whole
// header set for nothing; it is built only when the client actually sent a
// pair to strip or the request needs the nonce. The profile branches always
// build theirs through getProfileRequestHeaders.
const forwardedRequestInit = (request: NextRequest, nonce: string | null) =>
  nonce ||
  request.headers.has(LOCAL_HANDLE_REDIRECT_PATH_HEADER) ||
  request.headers.has(LOCAL_HANDLE_REDIRECT_SEARCH_HEADER) ||
  request.headers.has(NONCE_REQUEST_HEADER) ||
  request.headers.has(CSP_HEADER_NAME) ||
  (isXrpcPath(request.nextUrl.pathname) && request.headers.has('next-action'))
    ? { request: { headers: forwardedRequestHeaders(request, nonce) } }
    : undefined

const getProfileRequestHeaders = (
  request: NextRequest,
  nonce: string | null
) => {
  const headers = forwardedRequestHeaders(request, nonce)
  headers.set(LOCAL_HANDLE_REDIRECT_PATH_HEADER, request.nextUrl.pathname)
  headers.set(LOCAL_HANDLE_REDIRECT_SEARCH_HEADER, request.nextUrl.search)
  return headers
}

const withSecurityHeaders = (
  response: NextResponse,
  request: NextRequest,
  nonce: string | null
) => {
  // The public embed widgets are framable by third-party sites, so they get a
  // CSP with `frame-ancestors *` instead of the default `'none'`. Stored upload
  // bytes get the sandboxed media policy instead of the app's: the header set
  // here wins over the route's own (Next only appends a route header the
  // middleware response did not already carry), so the files route cannot
  // tighten it by itself.
  const { pathname } = request.nextUrl
  const header = isMediaFileRoutePath(pathname)
    ? getMediaFileContentSecurityPolicyHeader()
    : getContentSecurityPolicyHeaderForPath(pathname, nonce ?? undefined)
  if (!response.headers.has(header.key)) {
    response.headers.set(header.key, header.value)
  }

  // HSTS only on HTTPS responses. `request.nextUrl.protocol` is Next's own
  // answer, built from `x-forwarded-proto` (or the socket's TLS state), so a
  // TLS-terminating proxy is covered without reading the header here.
  const hsts = getStrictTransportSecurityHeader(request)
  if (hsts && !response.headers.has(hsts.key)) {
    response.headers.set(hsts.key, hsts.value)
  }

  return response
}

/** The 429 page when this request is one page too many, else null. */
const refuseOverPageLimit = async (
  request: NextRequest,
  nonce: string | null
): Promise<NextResponse | null> => {
  const result = await checkSignedOutPageLimit(request)
  if (result.allowed) return null

  const { pathname, search } = request.nextUrl
  const page = getRateLimitedPage({
    retryAfterSeconds: result.retryAfterSeconds,
    path: `${pathname}${search}`,
    embedded: pathname.startsWith('/embed/'),
    nonce
  })
  return withSecurityHeaders(
    new NextResponse(page, {
      status: 429,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': String(result.retryAfterSeconds)
      }
    }),
    request,
    nonce
  )
}

// Every page under app/(nosidebar)/auth; test/proxy.test.ts fails when a page
// there is missing from this list.
const VALID_AUTH_PAGES = new Set([
  '/auth/signin',
  '/auth/signup',
  '/auth/signup/check-email',
  '/auth/error',
  '/auth/confirmation',
  '/auth/confirmation/new',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/select-actor',
  '/auth/two-factor'
])

// An Accept naming any of these is an ActivityPub (or JSON) client: the
// actor and status negotiation below serves it the JSON document.
const ACTIVITY_PUB_CONTENT_TYPES = [
  'application/activity+json',
  'application/ld+json',
  'application/json'
]

const isRewrittenApiRoute = (pathname: string): boolean => {
  return pathname === '/inbox' || pathname.startsWith('/users/')
}

// Requests that can render an HTML document, and so need a nonce. Everything
// else the proxy runs on is an API/rewrite target, the service worker script,
// or stored upload bytes, none of which Next renders with a nonce.
// The OAuth endpoints that answer JSON; `/oauth/authorize` is a page and needs
// the nonce like any other document.
const OAUTH_API_PATHS = new Set([
  '/oauth/token',
  '/oauth/revoke',
  '/oauth/userinfo'
])

const isDocumentRequest = (pathname: string): boolean =>
  !pathname.startsWith('/api/') &&
  !isXrpcPath(pathname) &&
  !OAUTH_API_PATHS.has(pathname) &&
  !isRewrittenApiRoute(pathname) &&
  pathname !== '/sw.js' &&
  getRssFeedRewrite(pathname) === null

// The Web Share Target POST (app/manifest.ts). `public/sw.js` answers it on the
// device; before the worker is installed it reaches app/%5Fshare-target. A
// multipart one skips the proxy (see the matcher); any other POST passes the
// allowlist below to that route, which answers both the same way.
const SHARE_TARGET_PATH = '/_share-target'

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Reject non-canonical XRPC path spellings (percent-encoded, mixed-case,
  // duplicate leading slashes, trailing dot) directly with a plain 404 and no
  // nonce before any document handling or Next.js route matching.
  if (isNonCanonicalXrpcPath(pathname)) {
    return withSecurityHeaders(
      new NextResponse(null, { status: 404 }),
      request,
      null
    )
  }

  // An address that is not valid UTF-8 (`/%C0`) makes the page router throw,
  // and that answers 500.
  if (!isDecodablePath(pathname)) {
    return withSecurityHeaders(
      new NextResponse(null, { status: 400 }),
      request,
      null
    )
  }

  // One fresh nonce per document request. Next reads it from the request's CSP
  // header and tags its own scripts with it; the app reads the same value from
  // `x-nonce`. Non-document responses carry no nonce.
  const nonce = isDocumentRequest(pathname) ? generateNonce() : null

  // One host, never a list. HTTP/1.1 allows a single `Host`, and Next.js both
  // copies it into a missing `X-Forwarded-Host` and reads that header's first
  // entry in its own Server Action origin check, so refuse the request here.
  // This covers the routes the proxy runs on (see `config.matcher`), not the
  // ones it skips, such as a multipart `/api/*` request.
  if (request.headers.get('host')?.includes(',')) {
    return withSecurityHeaders(
      new NextResponse(null, { status: 400 }),
      request,
      nonce
    )
  }

  // Reject non-existent auth subpaths (e.g. /auth/callback) early with 404
  // so they do not fall through to the dynamic `/[actor]/[status]` route.
  if (
    (pathname === '/auth' || pathname.startsWith('/auth/')) &&
    !VALID_AUTH_PAGES.has(pathname)
  ) {
    return withSecurityHeaders(
      new NextResponse(null, { status: 404 }),
      request,
      nonce
    )
  }

  // Actor routes (/@username, /@username/statusId, etc.) only accept GET and HEAD.
  // Reject mutating methods with 405 Method Not Allowed rather than letting Next.js
  // treat POST as an unregistered Server Action (which throws 500).
  if (pathname.startsWith('/@')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return withSecurityHeaders(
        new NextResponse(null, {
          status: 405,
          headers: { Allow: 'GET, HEAD' }
        }),
        request,
        nonce
      )
    }
  }

  // Next.js App Router inspects incoming requests to determine if they are Server
  // Action invocations based on request method (POST), headers (e.g. Next-Action /
  // ACTION_HEADER), and content type (multipart/form-data or urlencoded). If a request
  // resembles an action or targets an action route but cannot be resolved, Next.js can
  // reject or fail the request.
  // In activities.next, POST requests are only valid on API route handlers (/api/*), XRPC
  // route handlers (/xrpc, /xrpc/*), OAuth route handlers (/oauth/*), admin Server Actions
  // (/admin, /admin/*, or with Next-Action header), and rewritten API routes (/inbox, /users/*).
  // All other page POSTs are rejected cleanly here.
  if (
    request.method === 'POST' &&
    !pathname.startsWith('/api/') &&
    !isXrpcPath(pathname) &&
    !pathname.startsWith('/oauth/') &&
    pathname !== '/admin' &&
    !pathname.startsWith('/admin/') &&
    pathname !== SHARE_TARGET_PATH &&
    !isRewrittenApiRoute(pathname) &&
    !request.headers.has('next-action')
  ) {
    return withSecurityHeaders(
      new NextResponse(null, { status: 404 }),
      request,
      nonce
    )
  }

  // Reject mutating methods (PUT, DELETE, PATCH) targeted at non-API routes.
  if (
    (request.method === 'PUT' ||
      request.method === 'DELETE' ||
      request.method === 'PATCH') &&
    !pathname.startsWith('/api/') &&
    !isXrpcPath(pathname) &&
    !pathname.startsWith('/oauth/') &&
    !isRewrittenApiRoute(pathname)
  ) {
    return withSecurityHeaders(
      new NextResponse(null, {
        status: 405,
        headers: { Allow: 'GET, HEAD' }
      }),
      request,
      nonce
    )
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (pathname === '/sw.js') {
      const response = withSecurityHeaders(
        NextResponse.next(forwardedRequestInit(request, nonce)),
        request,
        nonce
      )
      response.headers.set(
        'Cache-Control',
        'no-cache, no-store, must-revalidate'
      )
      return response
    }

    const acceptValue = request.headers.get('Accept')
    const acceptsActivityPub =
      acceptValue !== null &&
      acceptContainsContentTypes(acceptValue, ACTIVITY_PUB_CONTENT_TYPES)

    // The public RSS feeds (`/@user.rss`, `/users/user.rss`,
    // `/@user/fitness.rss`, `/tags/tag.rss`) go to their route handlers ahead
    // of the ActivityPub negotiation below (whose actor pattern would
    // otherwise read `user.rss` as a username) and of the handle rewrite onto
    // `/@user.rss@host`. The handler resolves the actor on the request's own
    // domain, so this needs no host.
    //
    // A profile feed address is also the canonical id (`/users/river.rss`) and
    // handle of an actor named `river.rss`, which a legacy row may hold (new
    // names may not end in `.rss`, see localUsernameSchema). Remote servers
    // dereference that id with an ActivityPub Accept, so such a request is not
    // a feed: it falls through to the negotiation below and the `/users/*`
    // rewrite and is served the actor document.
    const rssFeed = getRssFeedRewrite(pathname)
    if (rssFeed && !(rssFeed.collidesWithActor && acceptsActivityPub)) {
      const feedUrl = request.nextUrl.clone()
      feedUrl.pathname = rssFeed.path
      feedUrl.search = ''
      return withSecurityHeaders(
        NextResponse.rewrite(feedUrl, forwardedRequestInit(request, nonce)),
        request,
        nonce
      )
    }

    if (acceptsActivityPub) {
      // Actor route. The character class is the permissive historical one —
      // legacy usernames may start with `.` or `-` — and only the dot
      // segments `.` and `..` are refused: a rewrite to `/api/users/.` or
      // `/api/users/..` would be collapsed by the URL parser onto `/api`.
      if (/^\/@(?!\.\.?(?:\/|$))[a-zA-Z0-9._-]+$/.test(pathname)) {
        const matches = pathname.match(
          /^\/@(?!\.\.?(?:\/|$))(?<username>[a-zA-Z0-9._-]+)$/
        )
        const apiUrl = request.nextUrl.clone()
        apiUrl.pathname = `/api/users/${matches?.groups?.username}`
        return withSecurityHeaders(
          NextResponse.rewrite(apiUrl, forwardedRequestInit(request, nonce)),
          request,
          nonce
        )
      }

      // Actor status route
      if (/^\/@(?!\.\.?(?:\/|$))[a-zA-Z0-9._-]+\/[\w-]+$/.test(pathname)) {
        const matches = pathname.match(
          /^\/@(?!\.\.?(?:\/|$))(?<username>[a-zA-Z0-9._-]+)\/(?<statusId>[\w-]+)$/
        )
        const apiUrl = request.nextUrl.clone()
        apiUrl.pathname = `/api/users/${matches?.groups?.username}/statuses/${matches?.groups?.statusId}`
        return withSecurityHeaders(
          NextResponse.rewrite(apiUrl, forwardedRequestInit(request, nonce)),
          request,
          nonce
        )
      }
    }

    // After the RSS and ActivityPub rewrites, so feeds and federation are not
    // counted: an ActivityPub Accept on a remote handle still renders a page.
    const refusal = await refuseOverPageLimit(request, nonce)
    if (refusal) return refusal

    // The post embed card (`app/embed/[actor]/[status]`) reads its counts on
    // every request; a minute of browser cache spares a reader's reloads. Set
    // here because Next gives a dynamic page `private, no-store` unless the
    // response already carries a Cache-Control (see STATUS_EMBED_CACHE_CONTROL).
    if (isStatusEmbedPath(pathname)) {
      const response = withSecurityHeaders(
        NextResponse.next(forwardedRequestInit(request, nonce)),
        request,
        nonce
      )
      response.headers.set('Cache-Control', STATUS_EMBED_CACHE_CONTROL)
      return response
    }

    // Redirect actor with no host
    if (request.nextUrl.pathname.startsWith('/@')) {
      const pathname = request.nextUrl.pathname
      const totalAt = pathname.split('@').length - 1
      if (totalAt === 2) {
        return withSecurityHeaders(
          NextResponse.next({
            request: { headers: getProfileRequestHeaders(request, nonce) }
          }),
          request,
          nonce
        )
      }

      // On a host the env does not list (an added domain, or one we do not
      // serve at all) the app decides which domain the bare handle is on and
      // redirects to the full `/@user@domain` path.
      if (hasHostOutsideEnv(request.headers)) {
        const redirectUrl = request.nextUrl.clone()
        redirectUrl.pathname = HANDLE_REDIRECT_PATH
        redirectUrl.search = new URLSearchParams({
          path: pathname,
          query: request.nextUrl.search
        }).toString()
        return withSecurityHeaders(
          NextResponse.rewrite(
            redirectUrl,
            forwardedRequestInit(request, nonce)
          ),
          request,
          nonce
        )
      }

      const host = proxyHeaderHost(request.headers) || request.nextUrl.host
      const pathItems = pathname.split('/').slice(1)
      pathItems[0] = `${pathItems[0]}@${host}`

      const cloneUrl = request.nextUrl.clone()
      cloneUrl.pathname = `/${pathItems.join('/')}`
      return withSecurityHeaders(
        NextResponse.rewrite(cloneUrl, {
          request: { headers: getProfileRequestHeaders(request, nonce) }
        }),
        request,
        nonce
      )
    }

    return withSecurityHeaders(
      NextResponse.next(forwardedRequestInit(request, nonce)),
      request,
      nonce
    )
  }

  // Next renders the page for a POST that carries a Next-Action header, real or
  // not, and for the odd method nothing above refuses (QUERY, REPORT).
  const refusal = await refuseOverPageLimit(request, nonce)
  if (refusal) return refusal

  return withSecurityHeaders(
    NextResponse.next(forwardedRequestInit(request, nonce)),
    request,
    nonce
  )
}
