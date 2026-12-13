import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { generatePublicId, isPublicId } from '@/lib/utils/publicId'
import {
  idToUrl,
  safeIdToUrl,
  toIdPathSegment,
  urlToId
} from '@/lib/utils/urlToId'

describe('urlToId', () => {
  it('converts all / to :', () => {
    expect(urlToId('https://llun.test/users/test1')).toEqual(
      'llun.test:users:test1'
    )
    expect(urlToId('https://llun.test/users/test1/statuses/status-id')).toEqual(
      'llun.test:users:test1:statuses:status-id'
    )
  })

  it('handles empty strings', () => {
    expect(urlToId('')).toEqual('')
  })

  // A `?` or `#` in the colon form would end the id's URL path segment.
  it.each([
    {
      description: 'a query',
      url: 'https://llun.test/users/test1?param=value'
    },
    { description: 'a fragment', url: 'https://llun.test/users/test1#section' },
    { description: 'a WordPress post id', url: 'https://blog.test/?p=45083' }
  ])('gives a URL with $description the opaque form', ({ url }) => {
    const id = urlToId(url)

    expect(id.startsWith('apurl_')).toBe(true)
    expect(id).not.toMatch(/[?#]/)
    expect(idToUrl(id)).toEqual(url)
  })

  it('handles URLs with special characters', () => {
    expect(urlToId('https://llun.test/users/test-user+name')).toEqual(
      'llun.test:users:test-user+name'
    )
    expect(urlToId('https://llun.test/users/test%20user')).toEqual(
      'llun.test:users:test%20user'
    )
  })

  it('handles URLs without protocol', () => {
    expect(urlToId('llun.test/users/test1')).toEqual('llun.test:users:test1')
  })

  it('round trips opaque ActivityPub IDs with colons in path segments', () => {
    const actorId = 'https://bsky.brid.gy/ap/did:plc:abc123/statuses/post-1'

    expect(idToUrl(urlToId(actorId))).toEqual(actorId)
  })

  it('round trips URLs with ports', () => {
    const statusId = 'http://localhost:3001/users/test1/statuses/post-1'

    expect(idToUrl(urlToId(statusId))).toEqual(statusId)
  })

  it('round trips port-bearing IDs with no Buffer at all, as in the browser', () => {
    const actorId = 'https://localhost:3100/users/testuser'
    const RealBuffer = globalThis.Buffer
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).Buffer = undefined
    try {
      const encoded = urlToId(actorId)
      expect(encoded.startsWith('apurl_')).toBe(true)
      expect(encoded).not.toContain('/')
      expect(idToUrl(encoded)).toEqual(actorId)
    } finally {
      globalThis.Buffer = RealBuffer
    }
  })

  it('never uses the global Buffer, which would ship its polyfill to every page', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./urlToId.ts', import.meta.url)),
      'utf8'
    )
    // Any use at all (`Buffer.from`, `Buffer(`, `new Buffer`, `Buffer[…]`,
    // `typeof Buffer`), with the comments that explain the rule left out.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    expect(code).not.toMatch(/\bBuffer\b/)
  })
})

describe('idToUrl', () => {
  it('converts all : to /', () => {
    expect(idToUrl('llun.test:users:test1')).toEqual(
      'https://llun.test/users/test1'
    )
  })

  it('handles empty strings', () => {
    expect(idToUrl('')).toEqual('')
  })

  it('handles IDs with query parameters', () => {
    expect(idToUrl('llun.test:users:test1?param=value')).toEqual(
      'https://llun.test/users/test1?param=value'
    )
  })

  it('handles IDs with fragments', () => {
    expect(idToUrl('llun.test:users:test1#section')).toEqual(
      'https://llun.test/users/test1#section'
    )
  })

  it('handles IDs with special characters', () => {
    expect(idToUrl('llun.test:users:test-user+name')).toEqual(
      'https://llun.test/users/test-user+name'
    )
    expect(idToUrl('llun.test:users:test%20user')).toEqual(
      'https://llun.test/users/test%20user'
    )
  })

  it('preserves https protocol if already in the ID', () => {
    expect(idToUrl('https:llun.test:users:test1')).toEqual(
      'https://llun.test/users/test1'
    )
  })

  it('handles IDs with multiple consecutive colons', () => {
    expect(idToUrl('llun.test:users::test1')).toEqual(
      'https://llun.test/users//test1'
    )
  })

  it('returns an empty string for invalid opaque ActivityPub IDs', () => {
    expect(idToUrl('apurl_not-a-url')).toEqual('')
  })
})

describe('safeIdToUrl', () => {
  it('round-trips a colon-form cursor produced by urlToId', () => {
    const url = 'https://llun.test/users/test1/statuses/2'
    expect(safeIdToUrl(urlToId(url))).toEqual(url)
  })

  it('round-trips an opaque (apurl_) cursor produced by urlToId', () => {
    // URLs whose host/path carry a colon (e.g. a port) are encoded opaquely.
    const opaque = urlToId('https://llun.test:8443/users/test1')
    expect(opaque.startsWith('apurl_')).toBe(true)
    expect(safeIdToUrl(opaque)).toEqual('https://llun.test:8443/users/test1')
  })

  it('passes a raw status URL through unchanged', () => {
    // Raw URLs are already the stored id form; idToUrl would mangle the
    // double slash after the scheme, silently breaking the cursor.
    const url = 'https://mastodon.social/users/test1/statuses/123'
    expect(safeIdToUrl(url)).toEqual(url)
  })

  // A numeric Mastodon id (or other well-formed-but-unknown value) decodes to a
  // valid URL: it is accepted and the DB simply finds no matching row (empty
  // page), matching Mastodon — it must NOT 400.
  it.each([
    { description: 'numeric Mastodon id', value: '12345' },
    { description: 'colon-form host only', value: 'llun.test:users:1' }
  ])('accepts a well-formed-but-unknown cursor ($description)', ({ value }) => {
    expect(safeIdToUrl(value)).not.toBeNull()
  })

  // Genuinely undecodable cursors must yield null so the route returns 400, not
  // 500 and not silent wrong results.
  it.each([
    { description: 'empty string', value: '' },
    { description: 'whitespace only', value: '   ' },
    { description: 'undecodable opaque id', value: 'apurl_not-a-url' },
    { description: 'opaque id with junk base64', value: 'apurl_@@@@' },
    { description: 'bare percent signs', value: '%%%' },
    { description: 'spaces in value', value: 'a b c' }
  ])('returns null for malformed cursor ($description)', ({ value }) => {
    expect(safeIdToUrl(value)).toBeNull()
  })
})

describe('toIdPathSegment', () => {
  it('leaves a UUIDv7 public id untouched', () => {
    // The bug this guards: urlToId parses a bare uuid as a URL host and hands
    // back `<uuid>:`, which is neither a public id nor a decodable legacy id,
    // so no accept-side resolver can reach the stored row.
    const publicId = generatePublicId()

    expect(toIdPathSegment(publicId)).toEqual(publicId)
    expect(isPublicId(toIdPathSegment(publicId))).toBe(true)
    expect(urlToId(publicId)).toEqual(`${publicId}:`)
  })

  // Everything that is already an encoded id form travels verbatim: the route
  // resolvers accept all of them, so re-encoding can only corrupt them.
  it.each([
    { description: 'colon form', id: 'llun.test:users:test1' },
    {
      description: 'opaque apurl_ id',
      id: urlToId('https://llun.test:8443/u')
    },
    { description: 'numeric Mastodon id', id: '12345' },
    { description: 'empty string', id: '' }
  ])('passes $description through unchanged', ({ id }) => {
    expect(toIdPathSegment(id)).toEqual(id)
  })

  // Colon ids handed out before query-bearing URIs moved to the opaque form.
  it.each([
    {
      id: 'blog.test:?p=45083',
      url: 'https://blog.test/?p=45083'
    },
    {
      id: 'llun.test:users:test1#section',
      url: 'https://llun.test/users/test1#section'
    },
    {
      id: 'llun.test:users:test%20user',
      url: 'https://llun.test/users/test%20user'
    }
  ])('escapes the legacy id $id so the route reads it whole', ({ id, url }) => {
    const segment = toIdPathSegment(id)

    expect(segment).not.toMatch(/[?#]/)
    expect(
      new URL(`https://llun.test/api/v1/statuses/${segment}`).pathname
    ).toEqual(`/api/v1/statuses/${segment}`)
    expect(idToUrl(decodeURIComponent(segment))).toEqual(url)
  })

  // A raw AP URI is the one form that must still be encoded — its slashes would
  // otherwise split the route path — and the accept side decodes it back.
  it.each([
    {
      description: 'https URI',
      id: 'https://llun.test/users/test1/statuses/2'
    },
    {
      description: 'URI with a port',
      id: 'https://llun.test:8443/users/test1'
    },
    { description: 'http URI', id: 'http://llun.test/users/test1' }
  ])('encodes a raw AP URI ($description) into a slash-free id', ({ id }) => {
    const segment = toIdPathSegment(id)

    expect(segment).toEqual(urlToId(id))
    expect(segment).not.toContain('/')
    expect(safeIdToUrl(segment)).not.toBeNull()
  })

  // A path with a percent escape keeps the colon form, whose `%` the route
  // would decode away unless escaped.
  it.each([
    'https://blog.test/2024/%E0%B8%81',
    'https://llun.test/users/a%40b'
  ])('escapes the percent escapes of %s', (uri) => {
    const segment = toIdPathSegment(uri)

    expect(segment).not.toContain('/')
    expect(idToUrl(decodeURIComponent(segment))).toEqual(uri)
  })
})

describe('the no-Buffer guard', () => {
  const stripComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')

  it.each([
    'Buffer.from(x)',
    'Buffer(x)',
    'new Buffer(x)',
    "Buffer['from'](x)",
    'typeof Buffer'
  ])('catches %s', (line) => {
    expect(stripComments(`const a = 1\n${line}\n`)).toMatch(/\bBuffer\b/)
  })

  it('ignores Buffer named in a comment', () => {
    expect(
      stripComments(
        '// never name the global Buffer\n/* Buffer */\nconst a = 1'
      )
    ).not.toMatch(/\bBuffer\b/)
  })
})
