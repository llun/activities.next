import type { Keypair } from '@atproto/crypto'
import {
  AtUri,
  isAtUriString,
  isValidDid,
  isValidHandle
} from '@atproto/syntax'

import {
  getBlueskyAppViewDid,
  getBlueskyAppViewUrl,
  getBlueskyChatDid,
  getBlueskyChatUrl,
  getBlueskyModerationDid,
  getBlueskyModerationUrl
} from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { readXrpcError } from '@/lib/services/bluesky/agent'
import { logger } from '@/lib/utils/logger'
import {
  StreamByteLimitError,
  readResponseArrayBufferWithLimit
} from '@/lib/utils/streamLimit'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  assertPdsPermission,
  getPdsBearerToken,
  isPdsDpopAuthError,
  pdsAuthErrorResponse,
  requirePdsAccessAuth
} from './bearerAuth'
import type { PdsXrpcHandler, PdsXrpcHandlerContext } from './dispatch'
import {
  PdsExpiredTokenError,
  PdsInvalidTokenError,
  PdsRepoNotFoundError,
  PdsSessionKeysMissingError
} from './errors'
import { isPdsClientSignInEnabled } from './hostingPolicy'
import { loadPdsSigningKey } from './keys'
import { getDpopAccessToken } from './oauth/dpop'
import {
  OUTSIDE_SERVICE_MAX_BODY_BYTES,
  OUTSIDE_SERVICE_TIMEOUT_MS,
  outsideServiceFetch,
  resolveOutsideServiceOrigin
} from './outsideService'
import { handlePublicReadXrpc } from './publicRead'
import {
  type PdsRateLimitResult,
  consumePdsOutsideLookupRateLimit,
  consumePdsProxyRateLimit
} from './rateLimit'
import {
  type PatchReadAfterWriteResult,
  isReadAfterWriteNsid,
  patchReadAfterWriteResponse
} from './readAfterWrite'
import { resolvePdsRepoDidForDomain } from './reads'
import { fetchAtprotoService } from './serviceAuth'
import {
  XRPC_BLOB_CSP,
  type XrpcRateLimitStatus,
  pickTighterXrpcRateLimit,
  withXrpcRateLimitHeaders,
  xrpcErrorFromThrown,
  xrpcErrorResponse,
  xrpcMethodNotImplementedResponse,
  xrpcPassThroughResponse,
  xrpcRateLimitExceededResponse
} from './xrpc'

// The services a signed-in Bluesky app reaches through its PDS. An allowlist:
// each NSID maps to one configured service (DID and https origin from
// configuration), and an `atproto-proxy` header may name that same service,
// the AppView's notification service for the two push methods, or, for the
// few methods in `OUTSIDE_SERVICE_NSIDS`, a labeler or feed generator whose
// address is read from its DID document (`outsideService.ts`).

export const PDS_PROXY_MAX_REQUEST_BYTES = 2 * 1024 * 1024
export const PDS_PROXY_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
export const PDS_PROXY_TIMEOUT_MS = 15_000

// The request headers every service gets, built from this list and never by
// copying the request's: not the client's Authorization, Cookie, Host,
// X-Forwarded-*, nor the production gateway's X-Activity-Next-Gateway (a
// secret), X-Activity-Next-Host or X-Activity-Next-Client-IP.
export const PDS_PROXY_FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'atproto-accept-labelers'
] as const

// The app's own headers, which Bluesky's server passes on with a proxied
// call: interests, platform, the app's guess of where the user is, and the
// device and session ids. They go to Bluesky's configured services only,
// never to an outside one.
const isAppHeader = (name: string): boolean =>
  name.startsWith('x-atproto-') || name === 'x-bsky-topics'

// What a labeler or a feed generator the app names may be sent, by the
// service id in `atproto-proxy`, each with the HTTP method its lexicon gives
// it: a report, reading a report or an actioned subject back from the labeler
// that handled it and appealing there, and feed feedback.
const OUTSIDE_SERVICE_NSIDS: ReadonlyMap<
  string,
  ReadonlyMap<string, 'GET' | 'POST'>
> = new Map([
  [
    'atproto_labeler',
    new Map([
      ['com.atproto.moderation.createReport', 'POST'],
      ['tools.ozone.inbox.getReport', 'GET'],
      ['tools.ozone.inbox.getActionedSubject', 'GET'],
      ['tools.ozone.inbox.appealActionedSubject', 'POST']
    ])
  ],
  ['bsky_fg', new Map([['app.bsky.feed.sendInteractions', 'POST']])]
])

// The AppView's notification service, which the official app addresses its
// push registration to. It has the AppView's DID and address.
const PUSH_SERVICE_ID = 'bsky_notif'

// The upstream response headers passed back besides `Content-Type`.
export const PDS_PROXY_RETURNED_RESPONSE_HEADERS = [
  'content-language',
  'atproto-content-labelers',
  'atproto-repo-rev',
  'retry-after'
] as const

// The one repo read a signed-in app makes of another server's repo through
// its PDS (quote posts, lists, starter packs); listRecords and describeRepo
// stay local.
const FOREIGN_REPO_READ_NSID = 'com.atproto.repo.getRecord'

const PUSH_NSIDS = new Set([
  'app.bsky.notification.registerPush',
  'app.bsky.notification.unregisterPush'
])

export type PdsProxyService = {
  /** `<did>#<service id>`, as an `atproto-proxy` header names it. */
  ref: string
  /** The DID part: service-auth tokens' `aud`. */
  did: string
  origin: string
  /** Only a privileged app password's session may call it. */
  privileged: boolean
  /**
   * A labeler or feed generator the app named, reached at the address its DID
   * document gives: it never gets the app's own headers.
   */
  outside: boolean
}

const service = (
  configuredDid: string,
  serviceId: string,
  origin: string,
  privileged = false
): PdsProxyService => {
  const ref = configuredDid.includes('#')
    ? configuredDid
    : `${configuredDid}#${serviceId}`
  return { ref, did: ref.split('#')[0], origin, privileged, outside: false }
}

export const getPdsAppViewService = (): PdsProxyService =>
  service(getBlueskyAppViewDid(), 'bsky_appview', getBlueskyAppViewUrl())

export const getPdsChatService = (): PdsProxyService =>
  service(getBlueskyChatDid(), 'bsky_chat', getBlueskyChatUrl(), true)

export const getPdsModerationService = (): PdsProxyService =>
  service(
    getBlueskyModerationDid(),
    'atproto_labeler',
    getBlueskyModerationUrl()
  )

/**
 * The configured service `nsid` is forwarded to, or null when it is not
 * proxied.
 */
export const getPdsProxyService = (nsid: string): PdsProxyService | null => {
  if (nsid.startsWith('chat.bsky.')) return getPdsChatService()
  if (
    nsid === 'com.atproto.moderation.createReport' ||
    nsid.startsWith('tools.ozone.inbox.')
  ) {
    return getPdsModerationService()
  }
  if (nsid.startsWith('app.bsky.') || nsid === FOREIGN_REPO_READ_NSID) {
    return getPdsAppViewService()
  }
  return null
}

/**
 * The service a call is addressed to, as an OAuth `rpc:` permission names it
 * (`aud`): the `atproto-proxy` header when sent, else the service this server
 * sends the method to. Null when the method has no service here.
 */
const getPdsRequestedProxyAud = (
  req: Pick<Request, 'headers'>,
  nsid: string
): string | null =>
  req.headers.get('atproto-proxy')?.trim() ||
  (getPdsProxyService(nsid)?.ref ?? null)

export const xrpcInternalErrorResponse = (isHead = false): Response =>
  xrpcErrorResponse({
    error: 'InternalServerError',
    message: 'Internal Server Error',
    status: 500,
    isHead
  })

const invalidRequest = (message: string, isHead = false) =>
  xrpcErrorResponse({ error: 'InvalidRequest', message, status: 400, isHead })

// The reference PDS's answer for a feed whose generator DID it cannot read.
const unknownFeed = (isHead: boolean) =>
  xrpcErrorResponse({
    error: 'UnknownFeed',
    message: 'could not resolve feed did',
    status: 400,
    isHead
  })

/** The repo's signing key, which signs its service-auth tokens. */
export const loadPdsRepoKeypair = async (
  database: Database,
  did: string
): Promise<Keypair> => {
  const signingKey = await database.getPdsRepoSigningKey({ did })
  if (!signingKey) throw new PdsInvalidTokenError()
  return loadPdsSigningKey({ did, signingKey })
}

const headerValue = (
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined => {
  const value = headers[name]
  return Array.isArray(value) ? value.join(', ') : value
}

const JSON_MEDIA_TYPE_PATTERN =
  /^application\/(?:[a-z0-9!#$%&'*+.^_`|~-]+\+)?json$/

const getJsonContentType = (
  headers: Record<string, string | string[] | undefined>
): string | null => {
  const contentType = headerValue(headers, 'content-type')
    ?.replace(/[\r\n]+/g, '')
    .trim()
  const mediaType = contentType?.split(';')[0].trim().toLowerCase()
  return contentType &&
    !contentType.includes(',') &&
    mediaType &&
    JSON_MEDIA_TYPE_PATTERN.test(mediaType)
    ? contentType
    : null
}

// What goes back with an upstream body: JSON keeps its type, anything else is
// an inert download. A synthesised JSON error passes `includeContentHeaders`
// false so it keeps its own type and does not pick up the sandbox CSP.
const passBackHeaders = (
  upstream: Record<string, string | string[] | undefined>,
  hasBody: boolean,
  outside: boolean,
  includeContentHeaders = true
): Headers => {
  const headers = new Headers()
  if (includeContentHeaders) {
    const jsonContentType = getJsonContentType(upstream)
    if (jsonContentType) {
      headers.set('Content-Type', jsonContentType)
    } else if (hasBody) {
      headers.set('Content-Type', 'application/octet-stream')
      headers.set('Content-Security-Policy', XRPC_BLOB_CSP)
    }
  }
  for (const name of PDS_PROXY_RETURNED_RESPONSE_HEADERS) {
    if (!includeContentHeaders && name === 'content-language') continue
    if (outside && name !== 'retry-after') continue
    const value = headerValue(upstream, name)?.replace(/[\r\n]+/g, '')
    if (value) headers.set(name, value)
  }
  return headers
}

const upstreamFailure = (
  isHead: boolean,
  message = 'The upstream service could not be reached',
  headers?: HeadersInit
) =>
  xrpcErrorResponse({
    error: 'UpstreamFailure',
    message,
    status: 502,
    isHead,
    headers
  })

// Refused before any connection: the address is unsafe, or (for an outside
// service, whose fetch answers both alike) its name did not resolve.
const isUnsafeRemoteUrlError = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'ERR_UNSAFE_REMOTE_URL'

// The two answers the official client takes as "refresh the session and try
// again". From an outside service they say nothing about the session with
// this server.
const asksForSessionRefresh = (statusCode: number, body: string): boolean => {
  if (statusCode === 401) return true
  if (statusCode !== 400) return false
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) && parsed.error === 'ExpiredToken'
  } catch {
    // Not JSON as this server reads it, which a client may read differently
    // (it drops a leading byte order mark): not passed on.
    return true
  }
}

/**
 * Forwards the XRPC call `nsid` to `origin` and answers with what it answered:
 * its status, body and the allowed headers. `auth` adds a service-auth token
 * for the method; a transport or SSRF refusal answers 502 `UpstreamFailure`.
 * `outside` marks a service the app named (`PdsProxyService.outside`). It gets
 * none of the app's own headers, and the fetch and limits of
 * `outsideService.ts`. An address this server cannot call is the app's bad
 * request, 400, the same whether the address is refused or its name does not
 * resolve, so the answer does not tell which names exist on this server's own
 * network. Its answer cannot ask the app to refresh its session: that is 502,
 * as it is for `shieldSessionRefresh` (getFeed to a feed generator).
 */
export const forwardPdsXrpc = async ({
  req,
  origin,
  nsid,
  method,
  search,
  bodyBytes,
  auth,
  outside,
  appHeaders = true,
  shieldSessionRefresh,
  isHead,
  patchResponse
}: {
  req: Request
  origin: string
  nsid: string
  method: 'GET' | 'POST'
  /** The query string, `?…` or empty. */
  search: string
  bodyBytes?: Uint8Array
  auth?: {
    keypair: Pick<Keypair, 'sign'>
    iss: string
    aud: string
    lxm: string
  }
  outside: boolean
  /** False sends none of the app's own headers even to a configured service. */
  appHeaders?: boolean
  /** A 401 or ExpiredToken from this call is 502, not the app's session. */
  shieldSessionRefresh?: boolean
  isHead: boolean
  patchResponse?: (input: {
    body: string
    rev: string
    status: number
  }) => Promise<PatchReadAfterWriteResult | null>
}): Promise<Response> => {
  const headers: Record<string, string> = {}
  for (const name of PDS_PROXY_FORWARDED_REQUEST_HEADERS) {
    const value = req.headers.get(name)
    if (value !== null) headers[name] = value
  }
  if (!outside && appHeaders) {
    req.headers.forEach((value, name) => {
      if (isAppHeader(name)) headers[name] = value
    })
  }
  // shortcut: the body comes back as UTF-8 text, so a binary (non-JSON)
  // answer is altered; no proxied method answers one yet. Stream it raw when
  // one does.
  let result
  try {
    result = await fetchAtprotoService({
      origin,
      path: `/xrpc/${nsid}${search}`,
      method,
      headers,
      ...(bodyBytes !== undefined ? { bodyBytes } : {}),
      ...(auth ? { auth } : {}),
      ...(outside
        ? {
            fetch: outsideServiceFetch,
            maxBodyBytes: OUTSIDE_SERVICE_MAX_BODY_BYTES,
            timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS
          }
        : {
            maxBodyBytes: PDS_PROXY_MAX_RESPONSE_BYTES,
            timeoutInMilliseconds: PDS_PROXY_TIMEOUT_MS
          })
    })
  } catch (error) {
    // An outside service failing is the app's choice of service, and any
    // account can cause it: not a warning.
    logger[outside ? 'info' : 'warn']({
      message: 'Bluesky app call to an upstream service failed',
      nsid,
      origin,
      err: toLoggableError(error)
    })
    if (outside && isUnsafeRemoteUrlError(error)) {
      return invalidRequest(
        'That service has no address this server can call',
        isHead
      )
    }
    return upstreamFailure(isHead)
  }
  // A Response carries 200-599 only; anything else from upstream is a failure.
  if (
    result.statusCode < 200 ||
    result.statusCode > 599 ||
    ((outside || shieldSessionRefresh) &&
      asksForSessionRefresh(result.statusCode, result.body))
  ) {
    return upstreamFailure(isHead)
  }
  const responseHeaders = passBackHeaders(
    result.headers,
    result.body !== '',
    outside
  )
  if (result.statusCode === 500) {
    const parsed = getJsonContentType(result.headers)
      ? readXrpcError(result.body)
      : undefined
    if (!parsed?.error) {
      return upstreamFailure(
        isHead,
        parsed?.message ?? 'Upstream Failure',
        passBackHeaders(result.headers, result.body !== '', outside, false)
      )
    }
  }
  // The reference's pipethrough answers an upstream 500 as 502; other
  // statuses pass through.
  let responseStatus = result.statusCode === 500 ? 502 : result.statusCode
  let responseBody = result.body
  if (
    patchResponse &&
    !outside &&
    (result.statusCode === 200 || result.statusCode === 400) &&
    !result.bodyTruncated
  ) {
    const rev = responseHeaders.get('atproto-repo-rev')
    const contentType = responseHeaders
      .get('content-type')
      ?.split(';')[0]
      .trim()
      .toLowerCase()
    if (rev && contentType === 'application/json') {
      const patched = await patchResponse({
        body: result.body,
        rev,
        status: result.statusCode
      })
      if (patched) {
        responseBody = patched.body
        responseHeaders.set('Atproto-Upstream-Lag', String(patched.lag))
        if (patched.status !== undefined) responseStatus = patched.status
      }
    }
  }
  return xrpcPassThroughResponse({
    status: responseStatus,
    body: responseBody,
    headers: responseHeaders,
    isHead
  })
}

/**
 * A POST body of at most `maxBytes`, or null when it is larger.
 */
export const readPdsRequestBody = async (
  req: Request,
  maxBytes = PDS_PROXY_MAX_REQUEST_BYTES
): Promise<Uint8Array | null> => {
  // No body and no declared length: an empty body, not an unreadable one.
  if (!req.body && !req.headers.get('content-length')) return new Uint8Array(0)
  try {
    return new Uint8Array(
      await readResponseArrayBufferWithLimit(req, maxBytes, 'Request body')
    )
  } catch (error) {
    if (error instanceof StreamByteLimitError) return null
    throw error
  }
}

// registerPush and unregisterPush name the push service in their body; only
// the configured AppView's may be told about this account's devices.
const namesAppViewPushService = (bodyBytes: Uint8Array): boolean => {
  try {
    const body = JSON.parse(Buffer.from(bodyBytes).toString('utf8')) as unknown
    return (
      typeof body === 'object' &&
      body !== null &&
      (body as { serviceDid?: unknown }).serviceDid ===
        getPdsAppViewService().did
    )
  } catch {
    return false
  }
}

type PdsSession = Awaited<ReturnType<typeof requirePdsAccessAuth>>

// The request's live session, or the response that refuses it.
const authenticate = async (
  database: Database,
  { req, pdsDomain, isHead }: PdsXrpcHandlerContext
): Promise<PdsSession | Response> => {
  try {
    // Checked in runProxyForSession, which every proxied call goes through.
    return await requirePdsAccessAuth(database, req, {
      domain: pdsDomain.domain,
      authorize: 'in-handler'
    })
  } catch (error) {
    return pdsAuthErrorResponse(error, isHead)
  }
}

// Spends one call of the account's budget; the caller answers 429 when it is
// spent and puts the limiter's headers on the response otherwise.
const consumeLimit = (
  database: Database,
  did: string
): Promise<PdsRateLimitResult> => consumePdsProxyRateLimit(database, did)

/**
 * The service this call goes to: the configured one when `atproto-proxy` is
 * absent or names it; the AppView for a push method addressed to its
 * notification service; or the labeler or feed generator the header names, for
 * the methods `OUTSIDE_SERVICE_NSIDS` lists, each by its own HTTP method. Any
 * other header value is `refused`, an outside service whose address cannot be
 * read is `unresolved`, and `spendLookup`'s refusal comes back when the
 * address had to be looked up for `account` and its lookups are spent.
 */
const resolveProxyTarget = async (
  nsid: string,
  method: 'GET' | 'POST',
  configured: PdsProxyService,
  proxyHeader: string | null,
  account: string,
  spendLookup: () => Promise<PdsRateLimitResult>
): Promise<PdsProxyService | 'refused' | 'unresolved' | PdsRateLimitResult> => {
  const named = proxyHeader?.trim()
  if (named === undefined || named === configured.ref) return configured

  // Exactly `<did>#<service id>`: a list or a bare DID names no one service.
  const [did, serviceId, ...rest] = named.split('#')
  if (!serviceId || rest.length > 0) return 'refused'

  if (PUSH_NSIDS.has(nsid) && serviceId === PUSH_SERVICE_ID) {
    const appView = getPdsAppViewService()
    return did === appView.did ? appView : 'refused'
  }
  if (OUTSIDE_SERVICE_NSIDS.get(serviceId)?.get(nsid) !== method) {
    return 'refused'
  }
  // Which DIDs can be looked up at all is `resolveOutsideServiceOrigin`'s rule.
  const found = await resolveOutsideServiceOrigin(
    did,
    serviceId,
    account,
    spendLookup
  )
  if (found === null) return 'unresolved'
  return typeof found === 'string'
    ? { ref: named, did, origin: found, privileged: false, outside: true }
    : found
}

// app.bsky.feed.getFeed: the AppView forwards the service token to the feed's
// generator, which checks `aud` and `lxm`, so the token must be signed for the
// generator's DID and getFeedSkeleton. Read the generator record first, as
// Bluesky's PDS does. Answers the DID, or the response to send instead.
const resolveFeedGeneratorDid = async ({
  target,
  search,
  isHead
}: {
  target: PdsProxyService
  search: string
  isHead: boolean
}): Promise<string | Response> => {
  // One strict at-URI (scheme, NSID collection, record key), as the
  // reference's lexicon check and `collectionSafe`/`rkeySafe` demand.
  const feeds = new URLSearchParams(search).getAll('feed')
  let repo: string
  let collection: string
  let rkey: string
  try {
    if (feeds.length !== 1 || !isAtUriString(feeds[0])) throw new Error()
    const uri = new AtUri(feeds[0])
    repo = uri.host
    collection = uri.collectionSafe
    rkey = uri.rkeySafe
  } catch {
    return invalidRequest(
      'feed must be one at-URI with a collection and rkey',
      isHead
    )
  }
  // Only a feed generator record names the DID a token may be signed for.
  if (collection !== 'app.bsky.feed.generator') return unknownFeed(isHead)
  let result
  try {
    result = await fetchAtprotoService({
      origin: target.origin,
      path: `/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({
        repo,
        collection,
        rkey
      }).toString()}`,
      method: 'GET',
      headers: {},
      maxBodyBytes: PDS_PROXY_MAX_RESPONSE_BYTES,
      timeoutInMilliseconds: PDS_PROXY_TIMEOUT_MS
    })
  } catch (error) {
    logger.warn({
      message: 'Bluesky app call to a feed generator record failed',
      nsid: 'com.atproto.repo.getRecord',
      origin: target.origin,
      err: toLoggableError(error)
    })
    return upstreamFailure(isHead)
  }
  const { statusCode, body } = result
  // A 401 or ExpiredToken here would make the app refresh its session with
  // this server, which is not what happened.
  if (asksForSessionRefresh(statusCode, body)) return upstreamFailure(isHead)
  // Read as the reference's XRPC client does: a JSON error passes through
  // (500 as 502) and a 2xx JSON object is the record. Deliberately stricter
  // for an error: one that is not a JSON XRPC error (no error name, or not
  // JSON) is 502 here, where the reference names one from the status.
  // Anything else (another status or media type, a body cut off, not JSON
  // or not an object) is an upstream failure.
  const isJson = getJsonContentType(result.headers) !== null
  let value: unknown
  try {
    if (!isJson || result.bodyTruncated) throw new Error()
    value = JSON.parse(body)
  } catch {
    value = undefined
  }
  if (
    statusCode >= 400 &&
    statusCode <= 599 &&
    isRecord(value) &&
    typeof value.error === 'string'
  ) {
    return xrpcPassThroughResponse({
      status: statusCode === 500 ? 502 : statusCode,
      body,
      headers: passBackHeaders(result.headers, body !== '', false),
      isHead
    })
  }
  if (statusCode < 200 || statusCode > 299 || !isRecord(value)) {
    logger.warn({
      message: 'Bluesky app feed generator record answer was not readable',
      origin: target.origin,
      statusCode,
      bodyTruncated: result.bodyTruncated
    })
    return upstreamFailure(isHead)
  }
  const did = isRecord(value) && isRecord(value.value) ? value.value.did : null
  if (typeof did !== 'string' || !isValidDid(did)) return unknownFeed(isHead)
  return did
}

// The proxy for a session whose budget is already spent for this call. The
// status of the address lookup it spent, if any, rides out with the answer,
// so the caller can report the tighter of the two buckets.
const proxyForSession = async (
  context: PdsXrpcHandlerContext,
  database: Database,
  session: PdsSession
): Promise<{
  response: Response
  lookupStatus: XrpcRateLimitStatus | undefined
}> => {
  let lookupStatus: XrpcRateLimitStatus | undefined
  try {
    const response = await runProxyForSession(
      context,
      database,
      session,
      async () => {
        const status = await consumePdsOutsideLookupRateLimit(
          database,
          session.did
        )
        lookupStatus = status
        return status
      }
    )
    return { response, lookupStatus }
  } catch (error) {
    // The lookup may already be spent: its status rides out with the answer.
    return {
      response: xrpcErrorFromThrown(error, context.isHead),
      lookupStatus
    }
  }
}

const runProxyForSession = async (
  { req, pdsDomain, nsid, isHead }: PdsXrpcHandlerContext,
  database: Database,
  session: PdsSession,
  spendLookup: () => Promise<PdsRateLimitResult>
): Promise<Response> => {
  const configured = getPdsProxyService(nsid)
  if (!configured) return xrpcMethodNotImplementedResponse(isHead)
  // An OAuth session's rpc: permission, for the service the app addressed,
  // before any lookup, body read or token. Routing and the chat rule both read
  // `chat.bsky.` case-sensitively, so `CHAT.bsky.…` never reaches chat here.
  const aud = getPdsRequestedProxyAud(req, nsid) ?? configured.ref
  try {
    assertPdsPermission(session, (permissions) =>
      permissions.assertRpc({ aud, lxm: nsid })
    )
  } catch (error) {
    return pdsAuthErrorResponse(error, isHead)
  }

  const method = req.method === 'POST' ? 'POST' : 'GET'
  const target = await resolveProxyTarget(
    nsid,
    method,
    configured,
    req.headers.get('atproto-proxy'),
    session.did,
    spendLookup
  )
  if (target === 'refused') {
    return invalidRequest(
      `atproto-proxy names a service this server does not send ${nsid} to`,
      isHead
    )
  }
  if (target === 'unresolved') {
    return invalidRequest(
      'The address of that service could not be read',
      isHead
    )
  }
  if ('retryAfterSeconds' in target) {
    return xrpcRateLimitExceededResponse(
      target.retryAfterSeconds,
      isHead,
      target
    )
  }
  // The live app password's setting, never the token's scope claim. An OAuth
  // session's rpc: check above already decided direct messages.
  if (
    target.privileged &&
    session.kind === 'app-password' &&
    !session.privileged
  ) {
    return xrpcErrorResponse({
      error: 'InvalidToken',
      message: `Bad token method: this app password can't use direct messages. Create one with "Allow direct messages" in Settings › Other networks on ${pdsDomain.domain}.`,
      status: 400,
      isHead
    })
  }

  // A query: refused before any body is read or token signed, as XRPC does.
  if (nsid === 'app.bsky.feed.getFeed' && method !== 'GET') {
    return invalidRequest('app.bsky.feed.getFeed takes GET only', isHead)
  }

  let bodyBytes: Uint8Array | undefined
  if (method === 'POST') {
    const maxBytes = target.outside
      ? OUTSIDE_SERVICE_MAX_BODY_BYTES
      : PDS_PROXY_MAX_REQUEST_BYTES
    const body = await readPdsRequestBody(req, maxBytes)
    if (!body) {
      return xrpcErrorResponse({
        error: 'PayloadTooLarge',
        message: `Request body is larger than ${maxBytes} bytes`,
        status: 413
      })
    }
    if (PUSH_NSIDS.has(nsid) && !namesAppViewPushService(body)) {
      return invalidRequest(`serviceDid must be ${getPdsAppViewService().did}`)
    }
    bodyBytes = body
  }

  const url = req.nextUrl ?? new URL(req.url)
  const feedGeneratorDid =
    nsid === 'app.bsky.feed.getFeed' && !target.outside
      ? await resolveFeedGeneratorDid({ target, search: url.search, isHead })
      : null
  if (feedGeneratorDid instanceof Response) return feedGeneratorDid

  const keypair = await loadPdsRepoKeypair(database, session.did)
  const appView = getPdsAppViewService()
  const shouldPatch =
    !isHead &&
    !target.outside &&
    target.ref === appView.ref &&
    method === 'GET' &&
    isReadAfterWriteNsid(nsid)
  return forwardPdsXrpc({
    req,
    origin: target.origin,
    nsid,
    method,
    // Procedures can take parameters too (app.bsky.video.uploadVideo does).
    search: url.search,
    ...(bodyBytes !== undefined ? { bodyBytes } : {}),
    auth: {
      keypair,
      iss: session.did,
      aud: feedGeneratorDid ?? target.did,
      lxm: feedGeneratorDid ? 'app.bsky.feed.getFeedSkeleton' : nsid
    },
    outside: target.outside,
    shieldSessionRefresh: feedGeneratorDid !== null,
    isHead,
    ...(shouldPatch
      ? {
          patchResponse: ({ body, rev, status }) =>
            patchReadAfterWriteResponse({
              database,
              did: session.did,
              nsid,
              search: url.search,
              pdsHostname: pdsDomain.hostname,
              rev,
              body,
              appView,
              keypair,
              status
            })
        }
      : {})
  })
}

/**
 * The `proxy` category: `app.bsky.*` to the AppView, `chat.bsky.*` to the chat
 * service (privileged app passwords only), `createReport` and the moderation
 * inbox to the moderation service, and the methods of `OUTSIDE_SERVICE_NSIDS`
 * to the labeler or feed generator the app names, each with a 60-second
 * service-auth token for the method. The account's budget is spent before the
 * body is read or anything is checked.
 */
export const handleServiceProxy: PdsXrpcHandler = async (context) => {
  const { isHead } = context
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  const session = await authenticate(database, context)
  if (session instanceof Response) return session
  try {
    const limit = await consumeLimit(database, session.did)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        isHead,
        limit
      )
    }
    const { response, lookupStatus } = await proxyForSession(
      context,
      database,
      session
    ).catch((error: unknown) => ({
      response: xrpcErrorFromThrown(error, isHead),
      lookupStatus: undefined
    }))
    return withXrpcRateLimitHeaders(
      response,
      pickTighterXrpcRateLimit(limit, lookupStatus)
    )
  } catch (error) {
    return xrpcErrorFromThrown(error, isHead)
  }
}

// Whether `repo` (a DID or handle) names a repo this server hosts, on any
// domain and in any state: those keep the local answer and are never sent to
// the AppView (which would only ask this server back).
const isHostedRepo = async (
  database: Database,
  repo: string,
  domain: string
): Promise<boolean> => {
  if (isValidDid(repo))
    return (await database.getPdsRepo({ did: repo })) !== null
  // An invalid identifier gets the local read's InvalidRequest.
  if (!isValidHandle(repo)) return true
  if (await database.getPdsRepoByHandle({ handle: repo })) return true
  try {
    await resolvePdsRepoDidForDomain(database, { repo, domain })
    return true
  } catch (error) {
    if (error instanceof PdsRepoNotFoundError) return false
    throw error
  }
}

// Any refused Bearer token on a repo read is one answer, so the read says
// nothing about which repos are hosted here. An expired token keeps
// ExpiredToken, which apps refresh on, missing session keys stay the server's
// 500, and a DPoP failure keeps its own answer (nonce retry, insufficient
// scope), which is decided before any repo lookup.
const repoReadAuthFailure = (error: unknown, isHead: boolean): Response =>
  error instanceof PdsExpiredTokenError ||
  error instanceof PdsSessionKeysMissingError ||
  isPdsDpopAuthError(error)
    ? pdsAuthErrorResponse(error, isHead)
    : xrpcErrorResponse({
        error: 'AuthenticationRequired',
        message: 'Invalid or expired access token',
        status: 401,
        isHead
      })

/**
 * `com.atproto.repo.getRecord`: the public local read for a repo hosted here,
 * and for anyone without a bearer token; a signed-in app asking about another
 * server's repo goes to the AppView, as the reference PDS does. With a bearer
 * token the session is checked (and its budget spent) before any lookup of
 * the repo.
 */
export const handleRepoReadXrpc: PdsXrpcHandler = async (context) => {
  const { req, pdsDomain, isHead } = context
  const repo = (req.nextUrl ?? new URL(req.url)).searchParams.get('repo')
  if (!repo || (!getPdsBearerToken(req) && !getDpopAccessToken(req))) {
    return handlePublicReadXrpc(context)
  }
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  try {
    // The domain's switch, the same for every repo: off keeps S1's read.
    if (!(await isPdsClientSignInEnabled(database, pdsDomain.domain))) {
      return handlePublicReadXrpc(context)
    }
    let session: PdsSession
    try {
      // A hosted repo's read is public; another server's is proxied and
      // checked there.
      session = await requirePdsAccessAuth(database, req, {
        domain: pdsDomain.domain,
        authorize: 'in-handler'
      })
    } catch (error) {
      return repoReadAuthFailure(error, isHead)
    }
    const limit = await consumeLimit(database, session.did)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        isHead,
        limit
      )
    }
    let result: {
      response: Response
      lookupStatus: XrpcRateLimitStatus | undefined
    }
    try {
      result = (await isHostedRepo(database, repo, pdsDomain.domain))
        ? {
            response: await handlePublicReadXrpc(context),
            lookupStatus: undefined
          }
        : await proxyForSession(context, database, session)
    } catch (error) {
      result = {
        response: xrpcErrorFromThrown(error, isHead),
        lookupStatus: undefined
      }
    }
    return withXrpcRateLimitHeaders(
      result.response,
      pickTighterXrpcRateLimit(limit, result.lookupStatus)
    )
  } catch (error) {
    return xrpcErrorFromThrown(error, isHead)
  }
}
