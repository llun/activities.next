import { AsyncLocalStorage } from 'node:async_hooks'

import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

// Statuses whose Response must have a null body.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

// A revoke runs inside `withBlueskyFetchSignal`: the atproto client's
// `server.request` takes no signal, so the deadline reaches the network
// through this store instead.
const signalStore = new AsyncLocalStorage<AbortSignal>()

/** Runs `fn` with `signal` aborting every blueskyFetch call it makes. */
export const withBlueskyFetchSignal = <T>(
  signal: AbortSignal,
  fn: () => Promise<T>
): Promise<T> => signalStore.run(signal, fn)

// A WHATWG `fetch` for the atproto libraries (OAuth, DID and handle
// resolution, PDS calls) that sends every request through `safeRemoteFetch`:
// HTTPS only, public addresses only, DNS pinning, time and size limits. The
// libraries ask for `redirect: 'error'` or `'manual'` where the answer must
// come from the host they asked (metadata, DID documents, tokens), so those
// requests follow no redirect; `safeRemoteFetch` throws on one instead.
export const blueskyFetch = async (
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> => {
  const request = new Request(input, init)
  const method = request.method.toUpperCase()
  // Read the body as bytes, not text: an uploadBlob body is binary, and
  // `request.text()` would replace every invalid UTF-8 sequence with U+FFFD.
  // A JSON body is still sent byte-for-byte, so string callers are unaffected.
  const body =
    method === 'GET' || method === 'HEAD'
      ? undefined
      : new Uint8Array(await request.arrayBuffer())
  const stored = signalStore.getStore()
  const result = await safeRemoteFetch({
    url: request.url,
    method: method as 'GET',
    headers: Object.fromEntries(request.headers),
    ...(body !== undefined ? { bodyBytes: body } : {}),
    maxRedirects: request.redirect === 'follow' ? undefined : 0,
    allowCrossHostRedirects: false,
    signal: stored ? AbortSignal.any([stored, request.signal]) : request.signal
  })
  const headers = new Headers()
  for (const [name, value] of Object.entries(result.headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(name, item)
    }
  }
  return new Response(
    NULL_BODY_STATUSES.has(result.statusCode) || method === 'HEAD'
      ? null
      : result.body,
    { status: result.statusCode, headers }
  )
}
