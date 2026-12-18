import crypto from 'node:crypto'

const DIGEST_BYTES = 32

// FEP-8fcf: the XOR of the SHA-256 of every id, hex encoded. XOR makes it
// independent of order; an empty list is 64 zeros. Same bytes as Mastodon's
// `Account#remote_followers_hash` / `local_followers_hash`.
export const computeFollowersDigest = (ids: Iterable<string>): string => {
  const digest = Buffer.alloc(DIGEST_BYTES)
  for (const id of ids) {
    const hash = crypto.createHash('sha256').update(id, 'utf8').digest()
    for (let index = 0; index < DIGEST_BYTES; index++) {
      digest[index] ^= hash[index]
    }
  }
  return digest.toString('hex')
}

// `scheme://authority` of a URL, read from its raw text the way Mastodon's
// `Account::URL_PREFIX_RE` does (no normalisation, the port kept), so both
// sides agree on which ids belong to a host. Null for anything that is not an
// http(s) URL.
export const getUrlPrefix = (url: string): string | null =>
  /^https?:\/\/[^/?#]+/.exec(url)?.[0] ?? null

// Whether an id lives under a prefix from getUrlPrefix: the prefix itself or
// anything below `prefix/`, as Mastodon's `uri LIKE 'prefix/%' OR uri =
// 'prefix'`. A bare `startsWith(prefix)` would let `https://a.example.evil`
// count as `https://a.example`.
export const isIdUnderPrefix = (id: string, prefix: string): boolean =>
  id === prefix || id.startsWith(`${prefix}/`)

// The parsed `scheme://host[:port]` of an http(s) URL, or null.
export const getHttpOrigin = (url: string): string | null => {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.origin
      : null
  } catch {
    return null
  }
}

// Same scheme, host and port (`isSameActivityPubOrigin` compares the host
// only, so an `http://` URL would pass for an `https://` actor).
export const isSameHttpOrigin = (first: string, second: string) => {
  const origin = getHttpOrigin(first)
  return origin !== null && origin === getHttpOrigin(second)
}
