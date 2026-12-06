import { PdsOAuthError } from './errors'

// OAuth protocol endpoints answer JSON with RFC 6749 errors
// (`{ error, error_description }`) and their own CORS policy, not the Mastodon
// `{ error }` helpers: an OAuth client reads `error_description`, and the
// endpoints are called cross-origin by Bluesky apps with a `DPoP` header.
// Every answer carries a fresh `DPoP-Nonce` so a client can retry a proof.

export const OAUTH_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, DPoP',
  'Access-Control-Expose-Headers': 'DPoP-Nonce, WWW-Authenticate'
}

const baseHeaders = (nonce?: string): Headers => {
  const headers = new Headers(OAUTH_CORS_HEADERS)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  if (nonce) headers.set('DPoP-Nonce', nonce)
  return headers
}

export const oauthJsonResponse = (
  data: unknown,
  {
    status = 200,
    nonce,
    headers: extraHeaders
  }: { status?: number; nonce?: string; headers?: Record<string, string> } = {}
): Response => {
  const headers = baseHeaders(nonce)
  for (const [key, value] of Object.entries(extraHeaders ?? {})) {
    headers.set(key, value)
  }
  return new Response(JSON.stringify(data), { status, headers })
}

export const oauthErrorResponse = (
  error: PdsOAuthError,
  { nonce }: { nonce?: string } = {}
): Response =>
  oauthJsonResponse(
    { error: error.error, error_description: error.message },
    { status: error.statusCode, nonce, headers: error.headers }
  )

export const oauthOptionsResponse = (allowMethods: string): Response => {
  const headers = new Headers(OAUTH_CORS_HEADERS)
  headers.set('Access-Control-Allow-Methods', allowMethods)
  headers.set('Access-Control-Max-Age', '86400')
  headers.set('Cache-Control', 'no-store')
  return new Response(null, { status: 204, headers })
}

/** A 303 to the consent page, carrying the CORS and nonce headers. */
export const oauthRedirectResponse = (
  location: string,
  { nonce }: { nonce?: string } = {}
): Response => {
  const headers = new Headers(OAUTH_CORS_HEADERS)
  headers.set('Location', location)
  headers.set('Cache-Control', 'no-store')
  if (nonce) headers.set('DPoP-Nonce', nonce)
  return new Response(null, { status: 303, headers })
}

/** The gate is off: the endpoint does not exist on this host. */
export const oauthNotFoundResponse = (): Response =>
  oauthJsonResponse({ error: 'Not Found' }, { status: 404 })

/** The gate is off: the endpoint is not implemented on this host. */
export const oauthNotImplementedResponse = (): Response =>
  oauthJsonResponse(
    { error: 'MethodNotImplemented', message: 'Method Not Implemented' },
    { status: 501 }
  )
