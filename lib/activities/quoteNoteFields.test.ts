import jsonld, { type JsonLdDocument } from 'jsonld'

import {
  compactActivityPub,
  offlineDocumentLoader
} from '@/lib/activities/jsonld'
import { QUOTE_ACTIVITY_CONTEXT } from '@/lib/activities/quoteContext'
import {
  addQuoteFallbackToContent,
  getInteractionPolicyFields,
  getQuoteNoteFields
} from '@/lib/activities/quoteNoteFields'
import { StatusQuote } from '@/lib/types/domain/status'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_URL
} from '@/lib/utils/activitystream'

const QUOTED_STATUS_ID = 'https://remote.test/users/alice/statuses/1'
const STAMP_URI = 'https://remote.test/users/alice/quote_authorizations/abc'

const edge = (quote: Partial<StatusQuote> = {}): StatusQuote => ({
  quotedStatusId: QUOTED_STATUS_ID,
  state: 'accepted',
  ...quote
})

describe('getQuoteNoteFields', () => {
  it.each([{ state: 'pending' as const }, { state: 'accepted' as const }])(
    'writes the quote target under every compat alias on a $state edge',
    ({ state }) => {
      expect(getQuoteNoteFields(edge({ state }))).toMatchObject({
        quote: QUOTED_STATUS_ID,
        quoteUrl: QUOTED_STATUS_ID,
        quoteUri: QUOTED_STATUS_ID,
        _misskey_quote: QUOTED_STATUS_ID
      })
    }
  )

  it.each([
    { state: 'rejected' as const },
    { state: 'revoked' as const },
    { state: 'deleted' as const }
  ])('emits nothing for a $state edge', ({ state }) => {
    expect(getQuoteNoteFields(edge({ state }))).toBeNull()
  })

  it.each([
    { label: 'null', value: null },
    { label: 'undefined', value: undefined }
  ])('emits nothing when the edge is $label', ({ value }) => {
    expect(getQuoteNoteFields(value)).toBeNull()
  })

  it('carries the hosted stamp only on an accepted edge', () => {
    expect(
      getQuoteNoteFields(
        edge({ state: 'accepted', authorizationUri: STAMP_URI })
      )
    ).toHaveProperty('quoteAuthorization', STAMP_URI)
    // An unverified stamp on a pending edge would advertise approval the quoted
    // author never gave.
    expect(
      getQuoteNoteFields(
        edge({ state: 'pending', authorizationUri: STAMP_URI })
      )
    ).not.toHaveProperty('quoteAuthorization')
  })

  it('omits the stamp when an accepted edge has none stored', () => {
    expect(getQuoteNoteFields(edge({ state: 'accepted' }))).not.toHaveProperty(
      'quoteAuthorization'
    )
  })
})

describe('addQuoteFallbackToContent', () => {
  const FALLBACK = `<p class="quote-inline">RE: <a href="${QUOTED_STATUS_ID}">${QUOTED_STATUS_ID}</a></p>`

  it.each([{ state: 'pending' as const }, { state: 'accepted' as const }])(
    'prepends the fallback paragraph on a $state edge',
    ({ state }) => {
      expect(addQuoteFallbackToContent('<p>hi</p>', edge({ state }))).toEqual(
        `${FALLBACK}<p>hi</p>`
      )
    }
  )

  it.each([
    { state: 'rejected' as const },
    { state: 'revoked' as const },
    { state: 'deleted' as const }
  ])('leaves content alone on a $state edge', ({ state }) => {
    expect(addQuoteFallbackToContent('<p>hi</p>', edge({ state }))).toEqual(
      '<p>hi</p>'
    )
  })

  it.each([
    { label: 'null', value: null },
    { label: 'undefined', value: undefined }
  ])('leaves content alone when the edge is $label', ({ value }) => {
    expect(addQuoteFallbackToContent('<p>hi</p>', value)).toEqual('<p>hi</p>')
  })

  it('skips when the content already contains the quoted url', () => {
    const linked = `<p>see <a href="${QUOTED_STATUS_ID}">this</a></p>`
    expect(addQuoteFallbackToContent(linked, edge())).toEqual(linked)
  })

  it('skips when the content contains only the RAW form of an escapable quoted url', () => {
    // A local status stores raw author text, so a hand-pasted link keeps its
    // literal `&`. The raw half of the skip is what catches it — and this url
    // must carry an escapable character: when raw and escaped coincide, no
    // test can tell the raw branch from the escaped one.
    const withAmpersand = edge({
      quotedStatusId: 'https://charlie.example/statuses/9?ref=abc&v=2'
    })
    const rawMention =
      '<p>see https://charlie.example/statuses/9?ref=abc&v=2</p>'
    expect(addQuoteFallbackToContent(rawMention, withAmpersand)).toEqual(
      rawMention
    )
  })

  it('skips when the content contains only the ESCAPED form of the quoted url', () => {
    // A remote quote post stores its origin server's own fallback, where an
    // `&` in the quoted id is rendered `&amp;` — the only form HTML ever
    // carries. Matching the raw form alone double-prefixed such a note when it
    // was re-served through toActivityPubObject (a boosted remote quote post,
    // or one embedded in the /replies collection).
    const withAmpersand = edge({
      quotedStatusId: 'https://charlie.example/statuses/9?ref=abc&v=2'
    })
    const alreadyPrefixed =
      '<p class="quote-inline">RE: <a href="https://charlie.example/statuses/9?ref=abc&amp;v=2">https://charlie.example/statuses/9?ref=abc&amp;v=2</a></p><p>hi</p>'
    expect(addQuoteFallbackToContent(alreadyPrefixed, withAmpersand)).toEqual(
      alreadyPrefixed
    )
  })

  it('escapes the url when interpolating', () => {
    const hostile = edge({
      quotedStatusId: 'https://remote.test/statuses/9?a=1&b="<x>'
    })
    expect(addQuoteFallbackToContent('<p>hi</p>', hostile)).toEqual(
      '<p class="quote-inline">RE: <a href="https://remote.test/statuses/9?a=1&amp;b=&quot;&lt;x&gt;">https://remote.test/statuses/9?a=1&amp;b=&quot;&lt;x&gt;</a></p><p>hi</p>'
    )
  })

  it('uses quotedStatusUrl when present on the edge', () => {
    const customUrl = 'https://llun.test/@alice/123'
    const customEdge = edge({ quotedStatusUrl: customUrl })
    expect(addQuoteFallbackToContent('<p>hi</p>', customEdge)).toEqual(
      `<p class="quote-inline">RE: <a href="${customUrl}">${customUrl}</a></p><p>hi</p>`
    )
  })

  it('uses targetUrl when provided over edge properties', () => {
    const explicitUrl = 'https://llun.test/@bob/456'
    const customEdge = edge({ quotedStatusUrl: 'https://llun.test/@alice/123' })
    expect(
      addQuoteFallbackToContent('<p>hi</p>', customEdge, explicitUrl)
    ).toEqual(
      `<p class="quote-inline">RE: <a href="${explicitUrl}">${explicitUrl}</a></p><p>hi</p>`
    )
  })

  it('skips when the content already contains quotedStatusId even if targetUrl differs', () => {
    const linked = `<p>see <a href="${QUOTED_STATUS_ID}">this</a></p>`
    const customUrl = 'https://llun.test/@alice/123'
    expect(
      addQuoteFallbackToContent(linked, edge({ quotedStatusUrl: customUrl }))
    ).toEqual(linked)
  })

  it('never emits a non-http(s) href, even from a stored edge', () => {
    const unsafe = 'javascript:alert(document.domain)'
    expect(
      addQuoteFallbackToContent(
        '<p>hi</p>',
        edge({ quotedStatusId: unsafe, quotedStatusUrl: unsafe }),
        'data:text/html,<script>alert(1)</script>'
      )
    ).toEqual('<p>hi</p>')
  })

  it('falls back to the next http(s) candidate when targetUrl is unsafe', () => {
    expect(
      addQuoteFallbackToContent(
        '<p>hi</p>',
        edge(),
        'javascript:alert(document.domain)'
      )
    ).toEqual(`${FALLBACK}<p>hi</p>`)
  })

  it('produces only the fallback for empty content', () => {
    expect(addQuoteFallbackToContent('', edge({ state: 'pending' }))).toEqual(
      FALLBACK
    )
  })
})

// Every surface that emits these fields — sendNote/sendUpdateNote and the AP
// GET/outbox/replies routes — must declare QUOTE_ACTIVITY_CONTEXT. JSON-LD is
// context-driven, so a term the document never defines expands to a blank node
// and is stripped: the note keeps its content and silently loses its quote.
describe('quote fields under JSON-LD compaction', () => {
  const noteWith = (context: unknown) => ({
    '@context': context,
    id: 'https://llun.test/users/me/statuses/1',
    type: 'Note',
    attributedTo: 'https://llun.test/users/me',
    published: '2026-01-01T00:00:00Z',
    content: 'quoting',
    ...getQuoteNoteFields(
      edge({ state: 'accepted', authorizationUri: STAMP_URI })
    ),
    // Rides on EVERY note, quoting or not, which is why the context swap is
    // unconditional — so the terms behind it need guarding just as much as the
    // quote aliases do.
    ...getInteractionPolicyFields({
      actorId: 'https://llun.test/users/me',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
  })

  it('survives a receiver that compacts when the note declares QUOTE_ACTIVITY_CONTEXT', async () => {
    const result = (await compactActivityPub(
      noteWith(QUOTE_ACTIVITY_CONTEXT)
    )) as Record<string, unknown>

    expect(result.quote).toBe(QUOTED_STATUS_ID)
    expect(result.quoteUrl).toBe(QUOTED_STATUS_ID)
    expect(result.quoteUri).toBe(QUOTED_STATUS_ID)
    expect(result._misskey_quote).toBe(QUOTED_STATUS_ID)
    expect(result.quoteAuthorization).toBe(STAMP_URI)
    expect(result.interactionPolicy).toEqual({
      canQuote: {
        automaticApproval: ['as:Public'],
        manualApproval: []
      }
    })
  })

  it('expands to blank nodes under a strict receiver when the note declares only the ActivityStreams context', async () => {
    // Our own inbound `compactActivityPub` recovers undefined extension terms
    // via `EXTENSION_TERM_FALLBACK_CONTEXT`, so test the outbound contract with
    // raw `jsonld.expand`: a strict remote JSON-LD receiver sees only blank-node
    // predicates unless the outbound note declares `QUOTE_ACTIVITY_CONTEXT`.
    const [expanded] = (await jsonld.expand(
      noteWith(ACTIVITY_STREAM_URL) as JsonLdDocument,
      {
        documentLoader: offlineDocumentLoader
      }
    )) as unknown as Record<string, unknown>[]

    expect(expanded['https://www.w3.org/ns/activitystreams#content']).toEqual([
      { '@value': 'quoting' }
    ])
    expect(expanded['https://w3id.org/fep/044f#quote']).toBeUndefined()
    expect(
      expanded['https://www.w3.org/ns/activitystreams#quoteUrl']
    ).toBeUndefined()
    expect(expanded['http://fedibird.com/ns#quoteUri']).toBeUndefined()
    expect(
      expanded['https://misskey-hub.net/ns#_misskey_quote']
    ).toBeUndefined()
    expect(
      expanded['https://w3id.org/fep/044f#quoteAuthorization']
    ).toBeUndefined()
    expect(
      expanded['https://gotosocial.org/ns#interactionPolicy']
    ).toBeUndefined()
  })
})
