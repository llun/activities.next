// The FEP-8fcf `Collection-Synchronization` header. Its value reuses the
// HTTP-signature parameter syntax: comma-separated `key="value"` pairs.

export const COLLECTION_SYNCHRONIZATION_HEADER = 'Collection-Synchronization'

// Two URLs and a 64-character digest fit well inside this; anything longer is
// not a header we sent or would act on.
export const MAX_COLLECTION_SYNCHRONIZATION_HEADER_LENGTH = 4096

const DIGEST_PATTERN = /^[0-9a-f]{64}$/
const TOKEN_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
// Visible ASCII and space: what got and every peer accept in a header value.
const HEADER_VALUE_PATTERN = /^[\x20-\x7e]*$/

export type CollectionSynchronization = {
  collectionId: string
  url: string
  digest: string
}

type ParsedParams = Map<string, string>

// Parses `key="quoted value", key=token, ...`. Returns null on anything
// malformed (an unterminated quote, a missing `=`, a repeated key, a stray
// character), so a header we cannot read exactly is ignored.
const parseParams = (value: string): ParsedParams | null => {
  const params: ParsedParams = new Map()
  let index = 0
  const length = value.length
  const skipWhitespace = () => {
    while (index < length && (value[index] === ' ' || value[index] === '\t')) {
      index++
    }
  }

  skipWhitespace()
  if (index >= length) return null
  while (index < length) {
    const keyStart = index
    while (index < length && value[index] !== '=' && value[index] !== ',') {
      index++
    }
    const key = value.slice(keyStart, index).trim()
    if (!TOKEN_PATTERN.test(key) || value[index] !== '=') return null
    index++
    skipWhitespace()

    let paramValue = ''
    if (value[index] === '"') {
      index++
      let closed = false
      while (index < length) {
        const character = value[index]
        if (character === '\\') {
          if (index + 1 >= length) return null
          paramValue += value[index + 1]
          index += 2
          continue
        }
        if (character === '"') {
          closed = true
          index++
          break
        }
        paramValue += character
        index++
      }
      if (!closed) return null
    } else {
      const valueStart = index
      while (
        index < length &&
        value[index] !== ',' &&
        value[index] !== ' ' &&
        value[index] !== '\t'
      ) {
        index++
      }
      paramValue = value.slice(valueStart, index)
      if (!TOKEN_PATTERN.test(paramValue)) return null
    }

    if (params.has(key)) return null
    params.set(key, paramValue)

    skipWhitespace()
    if (index >= length) break
    if (value[index] !== ',') return null
    index++
    skipWhitespace()
    if (index >= length) return null
  }
  return params
}

const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export const parseCollectionSynchronization = (
  header: string | null | undefined
): CollectionSynchronization | null => {
  if (!header || header.length > MAX_COLLECTION_SYNCHRONIZATION_HEADER_LENGTH) {
    return null
  }
  const params = parseParams(header)
  if (!params) return null

  const collectionId = params.get('collectionId')
  const url = params.get('url')
  const digest = params.get('digest')?.toLowerCase()
  if (!collectionId || !url || !digest) return null
  if (!DIGEST_PATTERN.test(digest)) return null
  if (!isHttpUrl(collectionId) || !isHttpUrl(url)) return null
  return { collectionId, url, digest }
}

// Null when a value could not be sent as a header verbatim (a quote, a
// backslash or a non-ASCII character), so a delivery is never put at risk by
// the header it carries.
export const formatCollectionSynchronization = ({
  collectionId,
  url,
  digest
}: CollectionSynchronization): string | null => {
  if (
    [collectionId, url, digest].some(
      (value) =>
        !HEADER_VALUE_PATTERN.test(value) ||
        value.includes('"') ||
        value.includes('\\')
    )
  ) {
    return null
  }
  return `collectionId="${collectionId}", url="${url}", digest="${digest}"`
}
