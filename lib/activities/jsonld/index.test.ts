import fs from 'node:fs'
import path from 'node:path'

import {
  ACTIVITY_STREAMS_CONTEXT_URL,
  EXTENSION_TERM_FALLBACK_CONTEXT,
  SECURITY_V1_CONTEXT_URL,
  compactActivityPub,
  normalizeInputContext,
  offlineDocumentLoader
} from '@/lib/activities/jsonld'
import {
  BaseNote,
  getAttachments,
  getContent,
  getLanguage
} from '@/lib/activities/note'
import {
  NOTE_ACTIVITY_CONTEXT,
  NOTE_CONTEXT_TERMS
} from '@/lib/activities/noteContext'
import { Like } from '@/lib/types/activitypub'

const asRecord = (value: unknown) => value as Record<string, unknown>

describe('compactActivityPub', () => {
  it('canonicalises an array-valued type to a bare term', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/notes/1',
        type: ['Note'],
        attributedTo: 'https://remote.example/users/alice',
        content: 'hello',
        published: '2026-01-01T00:00:00Z'
      })
    )

    expect(result.type).toBe('Note')
    expect(result.id).toBe('https://remote.example/notes/1')
    expect(result.content).toBe('hello')
    expect(result['@context']).toBeUndefined()
  })

  it('resolves an inline id reference to a string', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: { id: 'https://remote.example/users/alice' },
        published: '2026-01-01T00:00:00Z'
      })
    )

    expect(result.attributedTo).toBe('https://remote.example/users/alice')
  })

  it('forces recipients to arrays and keeps the compact public alias', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        to: 'https://www.w3.org/ns/activitystreams#Public',
        cc: 'https://remote.example/users/alice/followers'
      })
    )

    expect(result.to).toEqual(['as:Public'])
    expect(result.cc).toEqual(['https://remote.example/users/alice/followers'])
  })

  it('forces alsoKnownAs to an array even for a single migration alias', async () => {
    // Mastodon emits `alsoKnownAs` as a set of ids. With only one alias the
    // value compacts to a scalar string unless the canonical context marks it
    // `@container: @set`, which then fails the actor schema's `string[]`.
    const result = asRecord(
      await compactActivityPub({
        '@context': [ACTIVITY_STREAMS_CONTEXT_URL, SECURITY_V1_CONTEXT_URL],
        id: 'https://remote.example/users/alice',
        type: 'Person',
        preferredUsername: 'alice',
        alsoKnownAs: ['https://old.example/users/alice']
      })
    )

    expect(result.alsoKnownAs).toEqual(['https://old.example/users/alice'])
  })

  // Both poll-option fields are forced to arrays by separate context overrides,
  // so guard both at the compaction layer (the layer that produces the
  // bare-object-vs-array shape the bug was about).
  it.each([{ field: 'oneOf' }, { field: 'anyOf' }])(
    'forces poll options ($field) to an array even for a single option',
    async ({ field }) => {
      const input: Record<string, unknown> = {
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/polls/1',
        type: 'Question',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        endTime: '2026-01-02T00:00:00Z'
      }
      input[field] = [
        {
          type: 'Note',
          name: 'Only choice',
          replies: { type: 'Collection', totalItems: 0 }
        }
      ]

      const result = asRecord(await compactActivityPub(input))

      const options = result[field] as Array<Record<string, unknown>>
      expect(Array.isArray(options)).toBe(true)
      expect(options).toHaveLength(1)
      expect(options[0].name).toBe('Only choice')
    }
  )

  it('keeps an embedded object but collapses a bare reference', async () => {
    const create = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/activities/1',
        type: 'Create',
        actor: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        object: {
          id: 'https://remote.example/notes/1',
          type: 'Note',
          attributedTo: 'https://remote.example/users/alice',
          content: 'embedded',
          published: '2026-01-01T00:00:00Z'
        }
      })
    )
    expect(asRecord(create.object).type).toBe('Note')
    expect(asRecord(create.object).content).toBe('embedded')

    const announce = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://remote.example/activities/2',
        type: 'Announce',
        actor: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        object: 'https://other.example/notes/9'
      })
    )
    expect(announce.object).toBe('https://other.example/notes/9')
  })

  it('keeps a custom emoji tag with a bare Emoji type', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          { toot: 'http://joinmastodon.org/ns#', Emoji: 'toot:Emoji' }
        ],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        tag: [
          {
            type: 'Emoji',
            name: ':blobcat:',
            updated: '2026-01-01T00:00:00Z',
            icon: {
              type: 'Image',
              mediaType: 'image/png',
              url: 'https://remote.example/emoji/blobcat.png'
            }
          }
        ]
      })
    )

    const tags = result.tag as Array<Record<string, unknown>>
    expect(tags).toHaveLength(1)
    expect(tags[0].type).toBe('Emoji')
    expect(tags[0].name).toBe(':blobcat:')
  })

  it('keeps a hashtag tag with a bare Hashtag type', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': [ACTIVITY_STREAMS_CONTEXT_URL, { Hashtag: 'as:Hashtag' }],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        tag: [
          {
            type: 'Hashtag',
            href: 'https://remote.example/tags/fediverse',
            name: '#fediverse'
          }
        ]
      })
    )

    const tags = result.tag as Array<Record<string, unknown>>
    expect(tags).toHaveLength(1)
    expect(tags[0].type).toBe('Hashtag')
    expect(tags[0].name).toBe('#fediverse')
  })

  // Emoji reactions arrive in two dialects: Pleroma/Akkoma's `EmojiReact`
  // (FEP-c0e0, litepub vocabulary) and Misskey's `Like` carrying `content` plus
  // `_misskey_reaction`. Both the matched type and the matched property must
  // survive compaction as bare terms, whichever way the sender declares them —
  // otherwise the reaction silently degrades to a plain favourite.
  it('keeps a bare EmojiReact type from a litepub-context sender', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          'http://litepub.social/schemas/litepub-0.1.jsonld'
        ],
        id: 'https://pleroma.example/activities/1',
        type: 'EmojiReact',
        actor: 'https://pleroma.example/users/alice',
        object: 'https://remote.example/notes/1',
        content: '🔥'
      })
    )

    expect(result.type).toBe('EmojiReact')
    expect(result.content).toBe('🔥')
    expect(result.object).toBe('https://remote.example/notes/1')
  })

  it('keeps an EmojiReact type declared as a full litepub IRI', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': ACTIVITY_STREAMS_CONTEXT_URL,
        id: 'https://pleroma.example/activities/2',
        type: 'http://litepub.social/ns#EmojiReact',
        actor: 'https://pleroma.example/users/alice',
        object: 'https://remote.example/notes/1',
        content: ':blobcat:',
        tag: [
          {
            type: 'http://joinmastodon.org/ns#Emoji',
            name: ':blobcat:',
            icon: {
              type: 'Image',
              url: 'https://pleroma.example/emoji/blobcat.png'
            }
          }
        ]
      })
    )

    expect(result.type).toBe('EmojiReact')
    const tags = result.tag as Array<Record<string, unknown>>
    expect(tags[0].type).toBe('Emoji')
  })

  it('keeps the FEP-c0e0 example EmojiReact readable', async () => {
    // Verbatim from FEP-c0e0 (context-less, as the spec's example is written).
    const result = asRecord(
      await compactActivityPub({
        actor: 'https://alice.social/users/alice',
        content: '🔥',
        type: 'EmojiReact',
        object:
          'https://bob.social/objects/57caeb99-424c-4692-b74f-0a6682050932'
      })
    )

    expect(result.type).toBe('EmojiReact')
    expect(result.content).toBe('🔥')
  })

  it('keeps _misskey_reaction when the sender defines it inline', async () => {
    // Shape of a real Misskey `renderLike`: the reaction is carried on both
    // `content` and `_misskey_reaction`, with the term defined in Misskey's own
    // context (which our offline loader cannot dereference).
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          {
            misskey: 'https://misskey-hub.net/ns#',
            _misskey_reaction: 'misskey:_misskey_reaction',
            toot: 'http://joinmastodon.org/ns#',
            Emoji: 'toot:Emoji'
          }
        ],
        id: 'https://misskey.example/likes/1',
        type: 'Like',
        actor: 'https://misskey.example/users/alice',
        object: 'https://remote.example/notes/1',
        content: ':blobcat:',
        _misskey_reaction: ':blobcat:',
        tag: [
          {
            id: 'https://misskey.example/emojis/blobcat',
            type: 'Emoji',
            name: ':blobcat:',
            icon: {
              type: 'Image',
              mediaType: 'image/png',
              url: 'https://misskey.example/files/blobcat.png'
            }
          }
        ]
      })
    )

    expect(result.type).toBe('Like')
    expect(result._misskey_reaction).toBe(':blobcat:')
    expect(result.content).toBe(':blobcat:')
    const tags = result.tag as Array<Record<string, unknown>>
    expect(tags[0].type).toBe('Emoji')
  })

  it.each([
    { description: 'the sender omits @context entirely', context: undefined },
    {
      description: 'the sender lists only ActivityStreams',
      context: ACTIVITY_STREAMS_CONTEXT_URL
    }
  ])('keeps _misskey_reaction when $description', async ({ context }) => {
    const result = asRecord(
      await compactActivityPub({
        ...(context ? { '@context': context } : {}),
        id: 'https://misskey.example/likes/2',
        type: 'Like',
        actor: 'https://misskey.example/users/alice',
        object: 'https://remote.example/notes/1',
        content: '👍',
        _misskey_reaction: '👍'
      })
    )

    expect(result.type).toBe('Like')
    expect(result._misskey_reaction).toBe('👍')
  })

  it('keeps quote extension terms when the sender defines them with full IRIs', async () => {
    // Mastodon 4.5 / Fedibird / Misskey each carry the quote target under their
    // own vocabulary and *define* those terms in the outbound @context. Without
    // matching aliases in CANONICAL_CONTEXT they compact to CURIEs/full IRIs and
    // vanish from the parsed note.
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          {
            quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
            quoteUri: 'http://fedibird.com/ns#quoteUri',
            _misskey_quote: 'https://misskey-hub.net/ns#_misskey_quote',
            quoteAuthorization: {
              '@id': 'https://w3id.org/fep/044f#quoteAuthorization',
              '@type': '@id'
            }
          }
        ],
        id: 'https://remote.example/notes/2',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        quote: 'https://llun.test/users/me/statuses/1',
        quoteUri: 'https://llun.test/users/me/statuses/1',
        _misskey_quote: 'https://llun.test/users/me/statuses/1',
        quoteAuthorization: 'https://llun.test/users/me/quote_authorizations/9'
      })
    )

    expect(result.quote).toBe('https://llun.test/users/me/statuses/1')
    expect(result.quoteUri).toBe('https://llun.test/users/me/statuses/1')
    expect(result._misskey_quote).toBe('https://llun.test/users/me/statuses/1')
    expect(result.quoteAuthorization).toBe(
      'https://llun.test/users/me/quote_authorizations/9'
    )
  })

  // The blank-node accident (`_:QuoteRequest`) only recovers a bare term when
  // the sender does NOT define the type. Mastodon DOES define these terms, so
  // assert the sender-defined-IRI path survives via a real alias.
  it.each([
    { type: 'QuoteRequest', iri: 'https://w3id.org/fep/044f#QuoteRequest' },
    {
      type: 'QuoteAuthorization',
      iri: 'https://w3id.org/fep/044f#QuoteAuthorization'
    }
  ])(
    'keeps a $type type as a bare term when the sender defines it with a full IRI',
    async ({ type, iri }) => {
      const result = asRecord(
        await compactActivityPub({
          '@context': [ACTIVITY_STREAMS_CONTEXT_URL, { [type]: iri }],
          id: 'https://remote.example/activities/1',
          type,
          actor: 'https://remote.example/users/alice'
        })
      )

      expect(result.type).toBe(type)
    }
  )

  it('keeps interactionPolicy.canQuote.automaticApproval an array for a single approver', async () => {
    // #1119-class regression: a single-element approval set must not collapse to
    // a scalar. `@container: @set` in CANONICAL_CONTEXT keeps it an array.
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          {
            gts: 'https://gotosocial.org/ns#',
            interactionPolicy: 'gts:interactionPolicy',
            canQuote: 'gts:canQuote',
            automaticApproval: {
              '@id': 'gts:automaticApproval',
              '@type': '@id',
              '@container': '@set'
            }
          }
        ],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        interactionPolicy: {
          canQuote: {
            automaticApproval: ['https://remote.example/users/alice/followers']
          }
        }
      })
    )

    const policy = asRecord(result.interactionPolicy)
    const canQuote = asRecord(policy.canQuote)
    expect(canQuote.automaticApproval).toEqual([
      'https://remote.example/users/alice/followers'
    ])
  })

  it('injects a default context for documents that omit @context', async () => {
    const result = asRecord(
      await compactActivityPub({
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        content: 'no context',
        published: '2026-01-01T00:00:00Z'
      })
    )

    expect(result.type).toBe('Note')
    expect(result.content).toBe('no context')
  })

  it('drops terms from unknown contexts without dereferencing them', async () => {
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          'https://malicious.example/should-never-be-fetched.jsonld'
        ],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z'
      })
    )

    expect(result.type).toBe('Note')
    expect(result.id).toBe('https://remote.example/notes/1')
  })

  // FEP-2c59. Mastodon and WordPress declare the term by a context URL the
  // offline loader does not serve, so both shapes are read through the
  // extension-term fallback.
  it.each([
    {
      description: 'declared by the socialweb context',
      context: [
        ACTIVITY_STREAMS_CONTEXT_URL,
        'https://purl.archive.org/socialweb/webfinger'
      ]
    },
    {
      description: 'left undefined by the sender',
      context: [ACTIVITY_STREAMS_CONTEXT_URL]
    }
  ])('keeps an actor webfinger handle $description', async ({ context }) => {
    const result = asRecord(
      await compactActivityPub({
        '@context': context,
        id: 'https://remote.example/users/alice',
        type: 'Person',
        preferredUsername: 'alice',
        webfinger: 'alice@handle.example'
      })
    )

    expect(result.webfinger).toBe('alice@handle.example')
  })

  it('still compacts when an inline context sets @direction but no @language', async () => {
    // Regression: dropping @direction must not synthesize an `@language:
    // undefined` key, which is invalid JSON-LD and would make compaction throw
    // and silently return the raw, un-normalized input. We assert compaction
    // actually ran by checking a side effect of it (recipients arrayified,
    // @context stripped) rather than a field that survives the raw fallback.
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          { '@direction': 'ltr', htmlMfm: 'https://w3id.org/fep/c16b#htmlMfm' }
        ],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        published: '2026-01-01T00:00:00Z',
        to: 'https://www.w3.org/ns/activitystreams#Public'
      })
    )

    expect(result.to).toEqual(['as:Public'])
    expect(result['@context']).toBeUndefined()
  })

  it('keeps scalar actor fields as strings despite a document default language', async () => {
    // Akkoma/Pleroma (litepub) actors set a document-level default language in
    // their inline @context. Left untouched, JSON-LD wraps every scalar string
    // into a language-tagged value object (and maps name/summary into
    // *Map containers), which breaks the strict Actor schema. The compactor
    // must strip the default language so these stay plain strings.
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          'https://litepub.example/schemas/litepub-0.1.jsonld',
          { '@language': 'und', htmlMfm: 'https://w3id.org/fep/c16b#htmlMfm' }
        ],
        id: 'https://litepub.example/users/sukino',
        type: 'Person',
        preferredUsername: 'sukino',
        name: 'Sukino VERSE',
        summary: 'a litepub actor',
        inbox: 'https://litepub.example/users/sukino/inbox',
        outbox: 'https://litepub.example/users/sukino/outbox'
      })
    )

    expect(result.preferredUsername).toBe('sukino')
    expect(result.name).toBe('Sukino VERSE')
    expect(result.summary).toBe('a litepub actor')
    expect(result.nameMap).toBeUndefined()
    expect(result.summaryMap).toBeUndefined()
  })

  it('recovers an actor public key defined only via a litepub context', async () => {
    // litepub defines publicKey, but our offline loader cannot resolve the
    // remote litepub context, and these actors do not list security/v1
    // themselves. Ensuring security/v1 is part of the expansion context keeps
    // the publicKey from being dropped.
    const publicKeyPem =
      '-----BEGIN PUBLIC KEY-----\nMIIBexample\n-----END PUBLIC KEY-----\n'
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          'https://litepub.example/schemas/litepub-0.1.jsonld',
          { '@language': 'und' }
        ],
        id: 'https://litepub.example/users/sukino',
        type: 'Person',
        preferredUsername: 'sukino',
        inbox: 'https://litepub.example/users/sukino/inbox',
        outbox: 'https://litepub.example/users/sukino/outbox',
        publicKey: {
          id: 'https://litepub.example/users/sukino#main-key',
          owner: 'https://litepub.example/users/sukino',
          publicKeyPem
        }
      })
    )

    expect(result.publicKey).toMatchObject({
      id: 'https://litepub.example/users/sukino#main-key',
      owner: 'https://litepub.example/users/sukino',
      publicKeyPem
    })
  })

  it('returns non-object input unchanged', async () => {
    await expect(
      compactActivityPub('https://remote.example/notes/1')
    ).resolves.toBe('https://remote.example/notes/1')
    await expect(compactActivityPub(null)).resolves.toBeNull()
  })

  it('falls back to the raw input when compaction fails', async () => {
    const malformed = {
      '@context': { '@version': 99 },
      id: 'https://remote.example/notes/1',
      type: 'Note'
    }
    await expect(compactActivityPub(malformed)).resolves.toBe(malformed)
  })
})

describe('Like schema tolerance', () => {
  // A `Like` that carries something unreadable where the reaction should be must
  // still parse as a plain favourite. Failing the whole activity would turn
  // favourites that worked before emoji reactions existed into a 400.
  it.each([
    {
      description: 'a language-tagged content object',
      content: { '@value': '🔥', '@language': 'ja' }
    },
    { description: 'a multi-value content array', content: ['🔥', '🎉'] },
    { description: 'a non-string content', content: 42 }
  ])('parses a Like with $description as a plain favourite', ({ content }) => {
    const parsed = Like.safeParse({
      id: 'https://remote.example/likes/1',
      type: 'Like',
      actor: 'https://remote.example/users/alice',
      object: 'https://llun.test/users/bob/statuses/1',
      content
    })

    expect(parsed.success).toBeTrue()
    expect(parsed.data?.content).toBeUndefined()
  })
})

describe('offlineDocumentLoader', () => {
  it('serves the bundled ActivityStreams context', async () => {
    const loaded = await offlineDocumentLoader(ACTIVITY_STREAMS_CONTEXT_URL)
    expect(loaded.documentUrl).toBe(ACTIVITY_STREAMS_CONTEXT_URL)
    const document = loaded.document as { '@context': Record<string, unknown> }
    expect(document['@context'].as).toBe(
      'https://www.w3.org/ns/activitystreams#'
    )
  })

  it('serves bundled contexts referenced over http', async () => {
    const loaded = await offlineDocumentLoader('http://w3id.org/security/v1')
    const document = loaded.document as { '@context': Record<string, unknown> }
    expect(document['@context']).toBeDefined()
    expect(document['@context'].publicKey).toBeDefined()
  })

  it('returns an empty context for unknown URLs instead of fetching', async () => {
    const loaded = await offlineDocumentLoader(
      'https://malicious.example/ctx.jsonld'
    )
    expect(loaded.document).toEqual({ '@context': {} })
  })
})

describe('normalizeInputContext', () => {
  const contextOf = (input: Record<string, unknown>) =>
    normalizeInputContext(input)['@context']

  it('applies the default context when @context is absent', () => {
    expect(contextOf({ id: 'https://remote.example/notes/1' })).toEqual([
      EXTENSION_TERM_FALLBACK_CONTEXT,
      ACTIVITY_STREAMS_CONTEXT_URL,
      SECURITY_V1_CONTEXT_URL
    ])
  })

  it('drops an undetermined default language and base direction but keeps inline terms', () => {
    const context = contextOf({
      '@context': [
        ACTIVITY_STREAMS_CONTEXT_URL,
        {
          '@language': 'und',
          '@direction': 'ltr',
          htmlMfm: 'https://x.example#m'
        }
      ]
    }) as unknown[]

    expect(context).toContainEqual({ htmlMfm: 'https://x.example#m' })
    const senderEntries = context.filter(
      (entry) => entry !== EXTENSION_TERM_FALLBACK_CONTEXT
    )
    expect(JSON.stringify(senderEntries)).not.toContain('@language')
    expect(JSON.stringify(senderEntries)).not.toContain('@direction')
  })

  it('preserves a meaningful default language (note language detection relies on it)', () => {
    const context = contextOf({
      '@context': [
        ACTIVITY_STREAMS_CONTEXT_URL,
        { '@language': 'th', '@direction': 'ltr' }
      ]
    }) as unknown[]

    // The real language stays; only the base direction is dropped.
    expect(context).toContainEqual({ '@language': 'th' })
    expect(JSON.stringify(context)).not.toContain('@direction')
  })

  it('adds security/v1 as the lowest-precedence fallback', () => {
    const context = contextOf({
      '@context': [
        ACTIVITY_STREAMS_CONTEXT_URL,
        { foo: 'https://x.example#foo' }
      ]
    }) as unknown[]

    // Prepended, so a sender's own contexts/terms still override it. Only the
    // extension-term fallback sits below it.
    expect(context[0]).toEqual(EXTENSION_TERM_FALLBACK_CONTEXT)
    expect(context[1]).toBe(SECURITY_V1_CONTEXT_URL)
    expect(context).toContain(ACTIVITY_STREAMS_CONTEXT_URL)
  })

  it('adds the extension-term fallback below every sender context', () => {
    const context = contextOf({
      '@context': [
        ACTIVITY_STREAMS_CONTEXT_URL,
        SECURITY_V1_CONTEXT_URL,
        { _misskey_reaction: 'https://misskey-hub.net/ns#_misskey_reaction' }
      ]
    }) as unknown[]

    expect(context[0]).toEqual(EXTENSION_TERM_FALLBACK_CONTEXT)
    expect(context.indexOf(ACTIVITY_STREAMS_CONTEXT_URL)).toBeGreaterThan(0)
  })

  it('does not duplicate security/v1 when the sender already lists it', () => {
    const context = contextOf({
      '@context': [ACTIVITY_STREAMS_CONTEXT_URL, SECURITY_V1_CONTEXT_URL]
    }) as unknown[]

    expect(
      context.filter((entry) => entry === SECURITY_V1_CONTEXT_URL)
    ).toHaveLength(1)
  })

  it.each([
    ['http scheme', 'http://w3id.org/security/v1'],
    ['trailing slash', 'https://w3id.org/security/v1/'],
    ['http scheme with trailing slash', 'http://w3id.org/security/v1/']
  ])('does not add a second security/v1 for the %s variant', (_label, url) => {
    const context = contextOf({
      '@context': [ACTIVITY_STREAMS_CONTEXT_URL, url]
    }) as unknown[]

    expect(context).not.toContain(SECURITY_V1_CONTEXT_URL)
    expect(context).toContain(url)
  })

  it('wraps a single string @context into an array with the fallback', () => {
    expect(contextOf({ '@context': ACTIVITY_STREAMS_CONTEXT_URL })).toEqual([
      EXTENSION_TERM_FALLBACK_CONTEXT,
      SECURITY_V1_CONTEXT_URL,
      ACTIVITY_STREAMS_CONTEXT_URL
    ])
  })

  it('passes non-object context entries through untouched', () => {
    const context = contextOf({
      '@context': [ACTIVITY_STREAMS_CONTEXT_URL, null, ['nested']]
    }) as unknown[]

    expect(context).toContain(null)
    expect(context).toContainEqual(['nested'])
  })

  it('does not mutate the caller input or its inline context objects', () => {
    const inlineContext = { '@language': 'und', '@direction': 'ltr' }
    const input = {
      '@context': [ACTIVITY_STREAMS_CONTEXT_URL, inlineContext],
      id: 'https://remote.example/users/a'
    }

    normalizeInputContext(input)

    // The original input and its nested context object are untouched.
    expect(input['@context']).toEqual([
      ACTIVITY_STREAMS_CONTEXT_URL,
      inlineContext
    ])
    expect(inlineContext).toEqual({ '@language': 'und', '@direction': 'ltr' })
  })
})

describe('compactActivityPub note language handling', () => {
  const noteWithContextLanguage = (language: string) => ({
    '@context': [ACTIVITY_STREAMS_CONTEXT_URL, { '@language': language }],
    id: 'https://remote.example/notes/1',
    type: 'Note',
    attributedTo: 'https://remote.example/users/alice',
    content: '<p>hello</p>',
    published: '2026-01-01T00:00:00Z'
  })

  it('keeps content readable and language null for an undetermined default', async () => {
    const note = (await compactActivityPub(
      noteWithContextLanguage('und')
    )) as unknown as BaseNote

    expect(getContent(note)).toBe('<p>hello</p>')
    // "und" carries no real language, so detection stays null (no regression).
    expect(getLanguage(note)).toBeNull()
  })

  it('preserves a meaningful default language for detection', async () => {
    const note = (await compactActivityPub(
      noteWithContextLanguage('th')
    )) as unknown as BaseNote

    expect(getContent(note)).toBe('<p>hello</p>')
    expect(getLanguage(note)).toBe('th')
  })

  // Pixelfed and Friendica send photos as `Image` attachments, not Mastodon's
  // `Document`. They must survive our inbox's compaction and come out of
  // getAttachments as media, or their posts arrive with no photos.
  it.each([
    [
      'Pixelfed',
      [
        ACTIVITY_STREAMS_CONTEXT_URL,
        SECURITY_V1_CONTEXT_URL,
        {
          pixelfed: 'http://pixelfed.org/ns#',
          Hashtag: 'as:Hashtag',
          sensitive: 'as:sensitive',
          commentsEnabled: {
            '@id': 'pixelfed:commentsEnabled',
            '@type': 'schema:Boolean'
          },
          schema: 'http://schema.org/'
        }
      ],
      [
        {
          type: 'Image',
          mediaType: 'image/jpeg',
          url: 'https://pixelfed.example/storage/m/_v2/1/photo.jpg',
          name: 'Sunrise over the lake',
          width: 1080,
          height: 1350
        }
      ],
      {
        type: 'Document',
        mediaType: 'image/jpeg',
        url: 'https://pixelfed.example/storage/m/_v2/1/photo.jpg',
        name: 'Sunrise over the lake',
        width: 1080,
        height: 1350
      }
    ],
    [
      'Friendica',
      [
        ACTIVITY_STREAMS_CONTEXT_URL,
        SECURITY_V1_CONTEXT_URL,
        { diaspora: 'https://diasporafoundation.org/ns/' }
      ],
      {
        type: 'Image',
        mediaType: 'image/jpeg',
        url: 'https://friendica.example/photo/8b4e0c5f2a1d-0.jpg',
        name: ''
      },
      {
        type: 'Document',
        mediaType: 'image/jpeg',
        url: 'https://friendica.example/photo/8b4e0c5f2a1d-0.jpg',
        name: ''
      }
    ]
  ])(
    'keeps a %s Image attachment through compaction',
    async (_server, context, attachment, expected) => {
      const result = await compactActivityPub({
        '@context': context,
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        content: '<p>Morning light</p>',
        published: '2026-01-01T00:00:00Z',
        attachment
      })

      expect(getAttachments(result as BaseNote)).toEqual([expected])
    }
  )

  // Round-trips a Note through the wire the way a receiving instance sees it:
  // serialised under the context this instance sends, then compacted by the
  // same processor our own inbox runs. Under the bare ActivityStreams context
  // every one of these terms expands to a blank node and is dropped, so this is
  // the only test that can catch the outbound context regressing.
  describe('terms this instance emits on a Note', () => {
    const noteOnTheWire = {
      '@context': NOTE_ACTIVITY_CONTEXT,
      id: 'https://llun.test/users/test1/statuses/1',
      type: 'Note',
      attributedTo: 'https://llun.test/users/test1',
      content: 'hello',
      published: '2026-01-01T00:00:00Z',
      attachment: [
        {
          type: 'Document',
          mediaType: 'image/png',
          url: 'https://llun.test/api/v1/files/medias/one.png',
          name: 'a photo',
          blurhash: 'LEHV6nWB2yk8pyo0adR*',
          focalPoint: [-0.5, 0.25]
        }
      ],
      tag: [
        {
          type: 'Mention',
          name: '@bob@remote.example',
          href: 'https://remote.example/users/bob'
        },
        {
          type: 'Hashtag',
          name: '#cycling',
          href: 'https://llun.test/tags/cycling'
        },
        {
          type: 'Emoji',
          id: 'https://llun.test/emojis/party',
          name: ':party:',
          icon: { type: 'Image', url: 'https://llun.test/emojis/party.png' }
        }
      ],
      quote: 'https://remote.example/notes/9',
      quoteUrl: 'https://remote.example/notes/9',
      quoteUri: 'https://remote.example/notes/9',
      _misskey_quote: 'https://remote.example/notes/9',
      quoteAuthorization: 'https://llun.test/authorizations/1',
      interactionPolicy: {
        canQuote: {
          automaticApproval: ['https://www.w3.org/ns/activitystreams#Public'],
          manualApproval: []
        }
      }
    }

    it('keeps the attachment blurhash and focal point through compaction', async () => {
      const result = asRecord(await compactActivityPub(noteOnTheWire))
      const attachment = asRecord(
        (result.attachment as Record<string, unknown>[])[0]
      )

      expect(attachment.blurhash).toBe('LEHV6nWB2yk8pyo0adR*')
      // Ordered, so an `@list` container rather than a plain set: x then y.
      expect(attachment.focalPoint).toEqual([-0.5, 0.25])
    })

    // Every compat alias `getNoteFromStatus` writes, not just the two Mastodon
    // reads: a receiver keying on the Fedibird or Misskey spelling loses the
    // quote edge entirely if only its own alias drops.
    it.each([
      ['quote', 'https://remote.example/notes/9'],
      ['quoteUrl', 'https://remote.example/notes/9'],
      ['quoteUri', 'https://remote.example/notes/9'],
      ['_misskey_quote', 'https://remote.example/notes/9'],
      ['quoteAuthorization', 'https://llun.test/authorizations/1']
    ])('keeps %s through compaction', async (key, expected) => {
      const result = asRecord(await compactActivityPub(noteOnTheWire))

      expect(result[key]).toEqual(expected)
    })

    // Asserted on the context rather than on a round trip: `stripJsonLdArtifacts`
    // recovers a blank-node `type`, so compacting through OUR reader keeps
    // `Hashtag`/`Emoji` whether we declare them or not. A receiver without that
    // recovery is the one that loses them, and the only thing this side can pin
    // is that we declare each type we emit under the IRI we accept it as.
    it.each([
      ['Hashtag', 'as:Hashtag'],
      ['Emoji', 'toot:Emoji']
    ])('declares the %s type it writes onto a Note', (term, iri) => {
      expect(NOTE_CONTEXT_TERMS[term as 'Hashtag' | 'Emoji']).toBe(iri)
    })

    // On every Note this instance emits, quoting or not, so losing it costs a
    // plain text post its quote policy.
    it('keeps the interaction policy through compaction', async () => {
      const result = asRecord(await compactActivityPub(noteOnTheWire))

      // The public collection comes back as the compact alias, which is what
      // compaction does to it everywhere (`toRecipientArray` canonicalises it
      // back) — the point here is that the policy survives at all.
      expect(result.interactionPolicy).toEqual({
        canQuote: {
          automaticApproval: ['as:Public'],
          manualApproval: []
        }
      })
    })
  })
})

describe('compactActivityPub extension term fallback', () => {
  const UNKNOWN_CONTEXT_URL = 'https://unknown.example/context.jsonld'
  const FEDIVERSE_FIXTURES_DIR = path.join(process.cwd(), 'lib/stub/fediverse')

  const listJsonFiles = (dir: string): string[] =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => {
        const fullPath = path.join(dir, entry.name)
        if (entry.isDirectory()) return listJsonFiles(fullPath)
        return entry.name.endsWith('.json') ? [fullPath] : []
      })
      .sort()

  // Collects property names whose value is non-null and non-empty (JSON-LD
  // expansion intentionally omits null and empty set values). Language-map
  // containers hold locale keys, not property terms, so we do not descend into
  // them.
  const collectPropertyNames = (
    value: unknown,
    names = new Set<string>()
  ): Set<string> => {
    if (Array.isArray(value)) {
      for (const item of value) collectPropertyNames(item, names)
      return names
    }
    if (!value || typeof value !== 'object') return names
    for (const [key, item] of Object.entries(value)) {
      if (key === '@context') continue
      if (item === null || item === undefined) continue
      if (Array.isArray(item) && item.length === 0) continue
      names.add(key)
      if (key === 'contentMap' || key === 'summaryMap' || key === 'nameMap') {
        continue
      }
      collectPropertyNames(item, names)
    }
    return names
  }

  // Terms present in third-party fixtures that this server deliberately does
  // not read, so compaction is allowed to drop or CURIE-compact them. Any other
  // dropped property fails the fixture table test.
  const IGNORED_FIXTURE_TERMS: Record<string, string> = {
    _misskey_content: 'Misskey MFM raw source; we read content',
    _misskey_requireSigninToViewContents: 'Misskey profile flag; not read',
    _misskey_summary: 'Misskey MFM bio source; we read summary',
    announce: 'Pixelfed capabilities policy; not read',
    atomUri: 'OStatus legacy Atom URI; not read',
    capabilities: 'Pixelfed/Pleroma capability flags; not read',
    category: 'PeerTube video category; not read',
    commentsEnabled: 'PeerTube/Lemmy/Pixelfed comment toggle; not read',
    conversation: 'OStatus legacy thread URI; not read',
    downloadEnabled: 'PeerTube download toggle; not read',
    featured:
      'Not read inbound; Misskey defines inline without @type:@id so it compacts to toot:featured',
    fps: 'PeerTube video frame rate; not read',
    identifier: 'PeerTube/Lemmy language or category identifier; not read',
    isCat: 'Misskey profile flag; not read',
    isLiveBroadcast: 'PeerTube livestream flag; not read',
    language:
      'PeerTube/Lemmy schema.org language object; getLanguage reads AS2 locale maps',
    like: 'Pixelfed capabilities policy; not read',
    originallyPublishedAt: 'PeerTube original publish timestamp; not read',
    playlists: 'PeerTube playlists collection; not read',
    postingRestrictedToMods: 'Lemmy/PeerTube group moderation flag; not read',
    size: 'PeerTube media byte size; not read',
    speakAsCat: 'Firefish/Misskey profile flag; not read',
    state: 'PeerTube video publication state; not read',
    uuid: 'PeerTube video UUID; not read',
    views: 'PeerTube view count; not read',
    waitTranscoding: 'PeerTube transcoding status; not read'
  }

  const fixtureEntries = listJsonFiles(FEDIVERSE_FIXTURES_DIR).map(
    (filePath) => ({
      name: path.relative(FEDIVERSE_FIXTURES_DIR, filePath),
      filePath
    })
  )

  it.each(fixtureEntries)(
    'preserves every read property in fixture $name',
    async ({ filePath }) => {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<
        string,
        unknown
      >
      const rawNames = collectPropertyNames(raw)
      const compacted = await compactActivityPub(raw)
      const compactedNames = collectPropertyNames(compacted)

      const unexpectedlyDropped = [...rawNames].filter(
        (name) =>
          !compactedNames.has(name) &&
          !Object.hasOwn(IGNORED_FIXTURE_TERMS, name)
      )

      expect(unexpectedlyDropped).toEqual([])
    }
  )

  it.each([
    { fixture: 'pleroma/note.json', sensitive: true },
    { fixture: 'pleroma/note.json', sensitive: false },
    { fixture: 'lemmy/page.json', sensitive: true },
    { fixture: 'lemmy/page.json', sensitive: false }
  ])(
    'keeps sensitive=$sensitive on $fixture',
    async ({ fixture, sensitive }) => {
      const raw = JSON.parse(
        fs.readFileSync(path.join(FEDIVERSE_FIXTURES_DIR, fixture), 'utf8')
      ) as Record<string, unknown>

      const compacted = asRecord(
        await compactActivityPub({ ...raw, sensitive })
      )

      expect(compacted.sensitive).toBe(sensitive)
    }
  )

  it.each([
    {
      label: 'unresolvable remote context only',
      context: [ACTIVITY_STREAMS_CONTEXT_URL, UNKNOWN_CONTEXT_URL]
    },
    { label: 'no @context at all', context: undefined }
  ])('preserves all extension terms with $label', async ({ context }) => {
    const withContext = (doc: Record<string, unknown>) =>
      context ? { '@context': context, ...doc } : doc

    const note = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/notes/1',
          type: 'Note',
          attributedTo: 'https://remote.example/users/alice',
          published: '2026-01-01T00:00:00Z',
          sensitive: true,
          quote: 'https://remote.example/notes/9',
          quoteUrl: 'https://remote.example/notes/9',
          quoteUri: 'https://remote.example/notes/9',
          _misskey_quote: 'https://remote.example/notes/9',
          quoteAuthorization: 'https://remote.example/stamps/1',
          interactionPolicy: {
            canQuote: {
              automaticApproval: [
                'https://www.w3.org/ns/activitystreams#Public'
              ],
              manualApproval: ['https://remote.example/users/alice/followers']
            }
          },
          attachment: [
            {
              type: 'Document',
              mediaType: 'image/jpeg',
              url: 'https://remote.example/media/1.jpg',
              thumbnailUrl: 'https://remote.example/media/1-thumb.jpg',
              blurhash: 'LEHV6nWB2yk8pyo0adR*',
              focalPoint: [-0.5, 0.25]
            }
          ],
          tag: [
            {
              type: 'Hashtag',
              href: 'https://remote.example/tags/ap',
              name: '#ap'
            },
            {
              type: 'Emoji',
              name: ':blob:',
              icon: {
                type: 'Image',
                url: 'https://remote.example/emoji/blob.png'
              }
            }
          ]
        })
      )
    )

    expect(note.sensitive).toBe(true)
    expect(note.quote).toBe('https://remote.example/notes/9')
    expect(note.quoteUrl).toBe('https://remote.example/notes/9')
    expect(note.quoteUri).toBe('https://remote.example/notes/9')
    expect(note._misskey_quote).toBe('https://remote.example/notes/9')
    expect(note.quoteAuthorization).toBe('https://remote.example/stamps/1')
    expect(note.interactionPolicy).toEqual({
      canQuote: {
        automaticApproval: ['as:Public'],
        manualApproval: ['https://remote.example/users/alice/followers']
      }
    })
    const attachments = note.attachment as Record<string, unknown>[]
    expect(attachments[0].blurhash).toBe('LEHV6nWB2yk8pyo0adR*')
    expect(attachments[0].focalPoint).toEqual([-0.5, 0.25])
    expect(attachments[0].thumbnailUrl).toBe(
      'https://remote.example/media/1-thumb.jpg'
    )
    const tags = note.tag as Record<string, unknown>[]
    expect(tags[0].type).toBe('Hashtag')
    expect(tags[1].type).toBe('Emoji')

    const poll = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/polls/1',
          type: 'Question',
          attributedTo: 'https://remote.example/users/alice',
          published: '2026-01-01T00:00:00Z',
          votersCount: 42
        })
      )
    )
    expect(poll.votersCount).toBe(42)

    const audio = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/audio/1',
          type: 'Audio',
          attributedTo: 'https://remote.example/users/alice',
          published: '2026-01-01T00:00:00Z',
          url: [
            {
              type: 'Link',
              mimeType: 'audio/ogg',
              href: 'https://remote.example/listen/1.ogg'
            }
          ]
        })
      )
    )
    expect(asRecord(audio.url).mimeType).toBe('audio/ogg')

    const htmlField =
      '<a href="https://alice.example/?a=1&amp;b=2" rel="me">alice.example</a>'
    const actor = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/users/alice',
          type: 'Person',
          preferredUsername: 'alice',
          manuallyApprovesFollowers: true,
          discoverable: true,
          indexable: true,
          memorial: true,
          suspended: true,
          movedTo: 'https://new.example/users/alice',
          alsoKnownAs: ['https://old.example/users/alice'],
          attributionDomains: ['blog.example'],
          featured: 'https://remote.example/users/alice/featured',
          featuredTags: 'https://remote.example/users/alice/tags',
          devices: 'https://remote.example/users/alice/devices',
          webfinger: 'alice@remote.example',
          attachment: [
            {
              type: 'PropertyValue',
              name: 'Website',
              value: htmlField
            }
          ]
        })
      )
    )
    expect(actor.manuallyApprovesFollowers).toBe(true)
    expect(actor.discoverable).toBe(true)
    expect(actor.indexable).toBe(true)
    expect(actor.memorial).toBe(true)
    expect(actor.suspended).toBe(true)
    expect(actor.movedTo).toBe('https://new.example/users/alice')
    expect(actor.alsoKnownAs).toEqual(['https://old.example/users/alice'])
    expect(actor.attributionDomains).toEqual(['blog.example'])
    expect(actor.featured).toBe('https://remote.example/users/alice/featured')
    expect(actor.featuredTags).toBe('https://remote.example/users/alice/tags')
    expect(actor.devices).toBe('https://remote.example/users/alice/devices')
    expect(actor.webfinger).toBe('alice@remote.example')
    const fields = actor.attachment as Record<string, unknown>[]
    expect(fields[0]).toEqual({
      type: 'PropertyValue',
      name: 'Website',
      value: htmlField
    })

    const quoteRequest = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/requests/1',
          type: 'QuoteRequest',
          actor: 'https://remote.example/users/alice',
          object: 'https://llun.test/users/me/statuses/1',
          instrument: 'https://remote.example/notes/1'
        })
      )
    )
    expect(quoteRequest.type).toBe('QuoteRequest')

    const quoteAuth = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/stamps/1',
          type: 'QuoteAuthorization',
          attributedTo: 'https://remote.example/users/alice',
          interactingObject: 'https://remote.example/notes/2',
          interactionTarget: 'https://remote.example/notes/1'
        })
      )
    )
    expect(quoteAuth.type).toBe('QuoteAuthorization')
    expect(quoteAuth.interactingObject).toBe('https://remote.example/notes/2')
    expect(quoteAuth.interactionTarget).toBe('https://remote.example/notes/1')

    const reaction = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/likes/1',
          type: 'Like',
          actor: 'https://remote.example/users/alice',
          object: 'https://llun.test/users/me/statuses/1',
          content: '🔥',
          _misskey_reaction: '🔥'
        })
      )
    )
    expect(reaction._misskey_reaction).toBe('🔥')

    const emojiReact = asRecord(
      await compactActivityPub(
        withContext({
          id: 'https://remote.example/reacts/1',
          type: 'EmojiReact',
          actor: 'https://remote.example/users/alice',
          object: 'https://llun.test/users/me/statuses/1',
          content: '🔥'
        })
      )
    )
    expect(emojiReact.type).toBe('EmojiReact')
  })

  it('lets a sender inline definition with another IRI win over the fallback', async () => {
    const custom = 'https://other.example/ns#'
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          {
            '@protected': true,
            other: custom,
            sensitive: 'other:sensitive',
            blurhash: 'other:blurhash',
            focalPoint: 'other:focalPoint',
            manuallyApprovesFollowers: 'other:manuallyApprovesFollowers',
            movedTo: 'other:movedTo',
            quote: 'other:quote',
            value: 'other:value'
          }
        ],
        id: 'https://other.example/objects/1',
        type: 'Note',
        sensitive: true,
        blurhash: 'LEHV6nWB2yk8pyo0adR*',
        focalPoint: [-0.5, 0.25],
        manuallyApprovesFollowers: true,
        movedTo: 'https://other.example/users/new',
        quote: 'https://other.example/notes/2',
        value: 'custom value'
      })
    )

    expect(result.sensitive).toBeUndefined()
    expect(result.blurhash).toBeUndefined()
    expect(result.focalPoint).toBeUndefined()
    expect(result.manuallyApprovesFollowers).toBeUndefined()
    expect(result.movedTo).toBeUndefined()
    expect(result.quote).toBeUndefined()
    expect(result.value).toBeUndefined()
    expect(result[`${custom}sensitive`]).toBe(true)
  })

  it.each([
    {
      label: 'fallback with unresolvable remote context',
      context: [ACTIVITY_STREAMS_CONTEXT_URL, UNKNOWN_CONTEXT_URL]
    },
    { label: 'no @context', context: undefined },
    {
      label: 'sender inline definition with @list',
      context: [
        ACTIVITY_STREAMS_CONTEXT_URL,
        {
          toot: 'http://joinmastodon.org/ns#',
          focalPoint: { '@id': 'toot:focalPoint', '@container': '@list' }
        }
      ]
    },
    {
      label: 'sender inline definition without @list',
      context: [
        ACTIVITY_STREAMS_CONTEXT_URL,
        {
          toot: 'http://joinmastodon.org/ns#',
          focalPoint: 'toot:focalPoint'
        }
      ]
    }
  ])(
    'preserves focalPoint order and equal pairs for $label',
    async ({ context }) => {
      for (const pair of [
        [-0.5, 0.25],
        [0.25, -0.5],
        [0, 0]
      ]) {
        const result = asRecord(
          await compactActivityPub({
            ...(context ? { '@context': context } : {}),
            id: 'https://remote.example/notes/1',
            type: 'Note',
            attachment: [
              {
                type: 'Document',
                mediaType: 'image/jpeg',
                url: 'https://remote.example/photo.jpg',
                focalPoint: pair
              }
            ]
          })
        )

        const attachment = asRecord(
          (result.attachment as Record<string, unknown>[])[0]
        )
        expect(attachment.focalPoint).toEqual(pair)
      }
    }
  )

  it.each([
    {
      label: 'unresolvable remote context',
      context: [ACTIVITY_STREAMS_CONTEXT_URL, UNKNOWN_CONTEXT_URL]
    },
    { label: 'no @context', context: undefined }
  ])(
    'keeps single-valued alsoKnownAs and attributionDomains as arrays with $label',
    async ({ context }) => {
      const result = asRecord(
        await compactActivityPub({
          ...(context ? { '@context': context } : {}),
          id: 'https://remote.example/users/alice',
          type: 'Person',
          preferredUsername: 'alice',
          alsoKnownAs: 'https://old.example/users/alice',
          attributionDomains: 'blog.example'
        })
      )

      expect(result.alsoKnownAs).toEqual(['https://old.example/users/alice'])
      expect(result.attributionDomains).toEqual(['blog.example'])
    }
  )

  it('keeps PropertyValue HTML value byte-for-byte without interfering with @value', async () => {
    const html =
      '<a href="https://example.org/a?x=1&amp;y=2" rel="nofollow noopener me"><span>example.org</span></a>'
    const result = asRecord(
      await compactActivityPub({
        '@context': [ACTIVITY_STREAMS_CONTEXT_URL, UNKNOWN_CONTEXT_URL],
        id: 'https://remote.example/users/alice',
        type: 'Person',
        preferredUsername: 'alice',
        summary: { '@value': 'hello', '@language': 'en' },
        attachment: [{ type: 'PropertyValue', name: 'Site', value: html }]
      })
    )

    expect(result.summaryMap).toEqual({ en: 'hello' })
    const fields = result.attachment as Record<string, unknown>[]
    expect(fields[0].value).toBe(html)
  })

  it('keeps fallback string terms as plain strings under a real document default @language', async () => {
    const html = '<a href="https://alice.example">alice.example</a>'
    const result = asRecord(
      await compactActivityPub({
        '@context': [
          ACTIVITY_STREAMS_CONTEXT_URL,
          UNKNOWN_CONTEXT_URL,
          { '@language': 'th' }
        ],
        id: 'https://remote.example/notes/1',
        type: 'Note',
        attributedTo: 'https://remote.example/users/alice',
        content: '<p>สวัสดี</p>',
        published: '2026-01-01T00:00:00Z',
        sensitive: true,
        quoteUrl: 'https://remote.example/notes/9',
        quoteUri: 'https://remote.example/notes/9',
        _misskey_quote: 'https://remote.example/notes/9',
        _misskey_reaction: '🔥',
        attachment: [
          {
            type: 'Document',
            mediaType: 'image/jpeg',
            url: 'https://remote.example/photo.jpg',
            blurhash: 'LEHV6nWB2yk8pyo0adR*'
          },
          { type: 'PropertyValue', name: 'Site', value: html }
        ]
      })
    )

    expect(getLanguage(result as unknown as BaseNote)).toBe('th')
    expect(result.sensitive).toBe(true)
    expect(result.quoteUrl).toBe('https://remote.example/notes/9')
    expect(result.quoteUri).toBe('https://remote.example/notes/9')
    expect(result._misskey_quote).toBe('https://remote.example/notes/9')
    expect(result._misskey_reaction).toBe('🔥')
    const attachments = result.attachment as Record<string, unknown>[]
    expect(attachments[0].blurhash).toBe('LEHV6nWB2yk8pyo0adR*')
    expect(attachments[1].value).toBe(html)
  })
})
