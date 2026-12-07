const OPAQUE_URL_ID_PREFIX = 'apurl_'

// A raw ActivityPub URI, as opposed to any of the encoded id forms (a UUIDv7
// publicId, the `host:path:segments` colon form, or an `apurl_` opaque id) —
// none of which can start with a scheme.
const RAW_URL_PATTERN = /^https?:\/\//

const toBase64Url = (value: string) =>
  value.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

const fromBase64Url = (value: string) =>
  value
    .padEnd(value.length + ((4 - (value.length % 4)) % 4), '=')
    .replaceAll('-', '+')
    .replaceAll('_', '/')

const encodeBase64Url = (value: string) => {
  // Use plain `base64` rather than `base64url`: the browser `buffer` polyfill
  // that Turbopack injects exposes a global `Buffer` but does NOT implement the
  // `base64url` encoding, so `toString('base64url')` throws `Unknown encoding`
  // in the bundle. Encode as `base64` (supported everywhere) and convert to the
  // url-safe alphabet ourselves via toBase64Url.
  if (typeof Buffer !== 'undefined') {
    return toBase64Url(Buffer.from(value, 'utf8').toString('base64'))
  }

  if (typeof btoa === 'function' && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(value)
    const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
      ''
    )
    return toBase64Url(btoa(binary))
  }

  throw new Error('Base64url encoding is not available')
}

const decodeBase64Url = (value: string) => {
  // Mirror encodeBase64Url: decode via the universally supported `base64`
  // encoding after restoring padding/alphabet, since the browser Buffer
  // polyfill cannot parse `base64url`.
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(fromBase64Url(value), 'base64').toString('utf8')
  }

  if (typeof atob !== 'function' || typeof TextDecoder === 'undefined') {
    throw new Error('Base64url decoding is not available')
  }

  const base64 = fromBase64Url(value)
  const binary = atob(base64)
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export const urlToId = (idInURLFormat: string) => {
  if (!idInURLFormat) return ''
  if (idInURLFormat.startsWith(OPAQUE_URL_ID_PREFIX)) return idInURLFormat

  try {
    // Handle URLs without protocol by adding a temporary one
    const urlString = idInURLFormat.startsWith('http')
      ? idInURLFormat
      : `https://${idInURLFormat}`

    const url = new URL(urlString)

    // The colon form cannot carry a port or a colon in the path, and its
    // `?`/`#` would end a URL path segment: a status whose id is
    // `https://blog.example/?p=1` (WordPress) became `blog.example:?p=1`,
    // which `/api/v1/statuses/:id` read as `blog.example:` and answered 404.
    // Those get the opaque form instead. idToUrl still reads the old
    // query-bearing colon ids that were already handed out.
    if (
      url.host.includes(':') ||
      url.pathname.includes(':') ||
      url.search ||
      url.hash
    ) {
      return `${OPAQUE_URL_ID_PREFIX}${encodeBase64Url(url.toString())}`
    }

    // Remove leading slash and replace all slashes with colons
    return `${url.host}:${url.pathname.slice(1).replaceAll('/', ':')}`
  } catch {
    // If URL parsing fails, return the original string
    return idInURLFormat
  }
}

export const idToUrl = (id: string) => {
  if (!id) return ''

  if (id.startsWith(OPAQUE_URL_ID_PREFIX)) {
    try {
      const decoded = decodeBase64Url(id.slice(OPAQUE_URL_ID_PREFIX.length))
      const decodedUrl = new URL(decoded)
      if (!['http:', 'https:'].includes(decodedUrl.protocol)) return ''
      return decoded
    } catch {
      return ''
    }
  }

  // Handle query parameters and fragments
  const [baseId, ...rest] = id.split(/([?#].*)/)
  const extras = rest.join('')

  // Check if the ID already contains the protocol
  if (id.startsWith('https:')) {
    // Replace the first colon with ://
    const withProtocol = id.replace('https:', 'https://')
    // Replace remaining colons with slashes, but skip the one in protocol
    return withProtocol.replace(/(?<!https:\/):(?!\/)/g, '/')
  }

  // Split by the first colon to get host and path
  const parts = baseId.split(':')
  const host = parts[0]
  const path = parts.slice(1).join('/')

  return `https://${host}/${path}${extras}`
}

/**
 * Encode a client-supplied id for use as a URL PATH segment of an id-accepting
 * API route.
 *
 * Those routes resolve their `[id]` through `resolveStatusIdParam` /
 * `resolveActorIdParam`, which accept ALL THREE client-facing forms: a UUIDv7
 * publicId, the legacy colon/`apurl_` encoding, and a raw ActivityPub URI. So
 * re-encoding on the client buys nothing for the last two — and it actively
 * CORRUPTS a publicId: `urlToId` parses a bare uuid as a URL host, so
 * `urlToId('0199a1b2-c3d4-7e5f-8a9b-0123456789ab')` returns it with a trailing
 * colon appended, a value that is neither a publicId nor a decodable legacy id.
 * No resolver can get back to the stored URI from it, and the request 404s.
 *
 * The one form that must still be transformed is a raw AP URI, whose slashes
 * would otherwise split the route path into extra segments. Those (and only
 * those) keep the legacy `urlToId` encoding, which the accept side reverses
 * with `idToUrl`.
 *
 * Ids that travel in a QUERY PARAM or a JSON body need no transformation at
 * all: pass them through unchanged and let `URLSearchParams`/`JSON.stringify`
 * escape them.
 */
export const toIdPathSegment = (id: string): string => {
  // A colon id can hold `?`, `#` or `%`: a legacy id handed out before urlToId
  // switched query- and fragment-bearing URIs to the opaque form, and any URI
  // whose path has a percent escape (a non-ASCII slug). Unescaped they would
  // cut or change the path segment. The route decodes its param once, so
  // escaping them gives the resolver the id as it was emitted.
  const encoded = RAW_URL_PATTERN.test(id) ? urlToId(id) : id
  return /[?#%]/.test(encoded) ? encodeURIComponent(encoded) : encoded
}

/**
 * Decode a client-supplied pagination cursor (an opaque id produced by
 * `urlToId`) back into a status URL, returning `null` when the value is not a
 * decodable id rather than silently yielding an empty/garbage string.
 *
 * `idToUrl` is intentionally permissive: an undecodable `apurl_…` cursor decodes
 * to `''`, and a structurally-broken value is mangled into a string that may not
 * be a valid URL. Timeline routes must turn such input into a deliberate 400
 * instead of passing `''`/garbage to the database (which silently returns wrong
 * or empty results). This validates that the decoded value parses as an http(s)
 * URL.
 *
 * A well-formed-but-unknown id (e.g. a numeric Mastodon id like `12345`) still
 * decodes to a valid URL and is returned as-is; the database simply finds no
 * matching row and the endpoint returns an empty page, matching Mastodon.
 */
export const safeIdToUrl = (value: string): string | null => {
  if (!value) return null

  // A raw status URL is already the stored id — pass it through instead of
  // letting idToUrl mangle the double slash after the scheme (encoded ids
  // never start with a scheme, so there is no ambiguity).
  if (RAW_URL_PATTERN.test(value)) {
    try {
      const { protocol } = new URL(value)
      return protocol === 'http:' || protocol === 'https:' ? value : null
    } catch {
      return null
    }
  }

  let decoded: string
  try {
    decoded = idToUrl(value)
  } catch {
    return null
  }
  if (!decoded) return null

  try {
    const { protocol } = new URL(decoded)
    if (protocol !== 'http:' && protocol !== 'https:') return null
  } catch {
    return null
  }

  return decoded
}
