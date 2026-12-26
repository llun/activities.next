import { getPublicProfiles } from '@/lib/services/bluesky/appview'
import {
  buildBlueskyFacets,
  normalizeBlueskyMentions
} from '@/lib/services/bluesky/richText'
import { readHashtags } from '@/lib/utils/text/convertMarkdownText'

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicProfiles: vi.fn()
}))

const decoder = new TextDecoder()
const encoder = new TextEncoder()

const sliceFacet = (
  text: string,
  index: { byteStart: number; byteEnd: number }
) =>
  decoder.decode(encoder.encode(text).subarray(index.byteStart, index.byteEnd))

describe('buildBlueskyFacets', () => {
  beforeEach(() => {
    vi.mocked(getPublicProfiles).mockReset()
    vi.mocked(getPublicProfiles).mockResolvedValue([])
  })

  it('returns empty array for plain text without facets', async () => {
    await expect(buildBlueskyFacets('just plain text')).resolves.toEqual([])
    expect(getPublicProfiles).not.toHaveBeenCalled()
  })

  it('computes UTF-8 byte offsets accurately after multibyte text and emoji', async () => {
    vi.mocked(getPublicProfiles).mockResolvedValue([
      { did: 'did:plc:alice123', handle: 'alice.bsky.social' }
    ])
    const text = 'สวัสดี 👨‍👩‍👧‍👦 @alice.bsky.social #ไทย https://example.com/path'
    const facets = await buildBlueskyFacets(text)

    expect(facets).toHaveLength(3)
    expect(facets.map((f) => sliceFacet(text, f.index))).toEqual([
      '@alice.bsky.social',
      '#ไทย',
      'https://example.com/path'
    ])
    expect(facets[0].features).toEqual([
      { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice123' }
    ])
    expect(facets[1].features).toEqual([
      { $type: 'app.bsky.richtext.facet#tag', tag: 'ไทย' }
    ])
    expect(facets[2].features).toEqual([
      {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://example.com/path'
      }
    ])
  })

  it('handles URLs at the end of sentences and preserves balanced parentheses', async () => {
    const text =
      'See (https://en.wikipedia.org/wiki/Foo_(bar)) and https://example.com/end.'
    const facets = await buildBlueskyFacets(text)

    expect(facets).toHaveLength(2)
    expect(facets.map((f) => sliceFacet(text, f.index))).toEqual([
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'https://example.com/end'
    ])
    expect(facets[0].features).toEqual([
      {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://en.wikipedia.org/wiki/Foo_(bar)'
      }
    ])
    expect(facets[1].features).toEqual([
      {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://example.com/end'
      }
    ])
  })

  it('resolves mentions case-insensitively and leaves unresolved mentions as plain text', async () => {
    vi.mocked(getPublicProfiles).mockResolvedValue([
      { did: 'did:plc:known', handle: 'Alice.Bsky.Social' }
    ])
    const text =
      'Hi @ALICE.bsky.social and @ghost.bsky.social (email user@example.com)'
    const facets = await buildBlueskyFacets(text)

    expect(getPublicProfiles).toHaveBeenCalledTimes(1)
    expect(getPublicProfiles).toHaveBeenCalledWith([
      'alice.bsky.social',
      'ghost.bsky.social'
    ])
    expect(facets).toHaveLength(1)
    expect(sliceFacet(text, facets[0].index)).toBe('@ALICE.bsky.social')
    expect(facets[0].features).toEqual([
      { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:known' }
    ])
  })

  it('handles overlapping URL/mention/tag spans and adjacent facets', async () => {
    vi.mocked(getPublicProfiles).mockResolvedValue([
      { did: 'did:plc:bob', handle: 'bob.bsky.social' }
    ])
    const text =
      'https://example.com/@alice.bsky.social#frag (@bob.bsky.social) #one #two #123'
    const facets = await buildBlueskyFacets(text)

    // Only @bob.bsky.social is queried: @alice.bsky.social sits inside the URL.
    expect(getPublicProfiles).toHaveBeenCalledWith(['bob.bsky.social'])
    expect(facets.map((f) => sliceFacet(text, f.index))).toEqual([
      'https://example.com/@alice.bsky.social#frag',
      '@bob.bsky.social',
      '#one',
      '#two'
    ])
    expect(facets.map((f) => f.features[0])).toEqual([
      {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://example.com/@alice.bsky.social#frag'
      },
      { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:bob' },
      { $type: 'app.bsky.richtext.facet#tag', tag: 'one' },
      { $type: 'app.bsky.richtext.facet#tag', tag: 'two' }
    ])
  })

  it('cuts no hashtag that is whole on this server', async () => {
    const tags = [
      'Eisvögel',
      'Eisvo\u0308gel',
      'นก',
      'ค่ำ',
      '日本語',
      'हिन्दी',
      'コード・ラボ',
      'می\u200Cخواهم',
      '1_1'
    ]
    const text = tags.map((tag) => `#${tag}`).join(' ')
    expect(readHashtags(text)).toEqual(tags)

    const facets = await buildBlueskyFacets(text)
    expect(
      facets.map((facet) => (facet.features[0] as { tag: string }).tag)
    ).toEqual(tags)
  })

  it('does not treat Fediverse double-@ mentions as Bluesky handle mentions', async () => {
    const text = 'Reply to @alice.bsky.social@mastodon.social'
    const facets = await buildBlueskyFacets(text)

    expect(getPublicProfiles).not.toHaveBeenCalled()
    expect(facets).toEqual([])
  })

  it('uses known handles instead of asking the AppView', async () => {
    const text = 'hi @alice.bsky.social and @ghost.bsky.social'
    const facets = await buildBlueskyFacets(text, {
      knownHandles: new Map([['alice.bsky.social', 'did:plc:alice123']])
    })

    expect(getPublicProfiles).toHaveBeenCalledWith(['ghost.bsky.social'])
    expect(facets).toEqual([
      {
        index: {
          byteStart: 3,
          byteEnd: 3 + '@alice.bsky.social'.length
        },
        features: [
          { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice123' }
        ]
      }
    ])
  })

  it('adds fediverse mention and link facets at UTF-8 byte offsets', async () => {
    const text = '@a@b.example it’s ok 😅 @c@d.example'
    const facets = await buildBlueskyFacets(text, {
      fediverseFacets: new Map([
        [
          '@a@b.example',
          {
            $type: 'app.bsky.richtext.facet#mention' as const,
            did: 'did:plc:a'
          }
        ],
        [
          '@c@d.example',
          {
            $type: 'app.bsky.richtext.facet#link' as const,
            uri: 'https://d.example/@c'
          }
        ]
      ])
    })

    expect(getPublicProfiles).not.toHaveBeenCalled()
    expect(facets.map((facet) => sliceFacet(text, facet.index))).toEqual([
      '@a@b.example',
      '@c@d.example'
    ])
    expect(facets.map((facet) => facet.features)).toEqual([
      [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:a' }],
      [
        {
          $type: 'app.bsky.richtext.facet#link',
          uri: 'https://d.example/@c'
        }
      ]
    ])
  })

  it('skips a fediverse mention cut short or inside a URL', async () => {
    const fediverseFacets = new Map([
      [
        '@a@b.example',
        { $type: 'app.bsky.richtext.facet#mention' as const, did: 'did:plc:a' }
      ]
    ])

    await expect(
      buildBlueskyFacets('@a@b.exam 😅', { fediverseFacets })
    ).resolves.toEqual([])
    await expect(
      buildBlueskyFacets('@a@b.example.com hi', { fediverseFacets })
    ).resolves.toEqual([])
    // The URL carries its own link facet; the mention inside it adds nothing.
    const facets = await buildBlueskyFacets('https://x.test/?u=@a@b.example', {
      fediverseFacets
    })
    expect(facets.map((facet) => facet.features)).toEqual([
      [
        {
          $type: 'app.bsky.richtext.facet#link',
          uri: 'https://x.test/?u=@a@b.example'
        }
      ]
    ])
  })
})

describe('normalizeBlueskyMentions', () => {
  it('rewrites @<handle>@bsky.app mentions to @<handle> while leaving other mentions, emails, and URLs intact', () => {
    expect(normalizeBlueskyMentions('@alice.bsky.social@bsky.app hello!')).toBe(
      '@alice.bsky.social hello!'
    )
    expect(
      normalizeBlueskyMentions(
        'Thanks @Alice.Bsky.Social@BSKY.APP, @bob.example.com@bsky.app.'
      )
    ).toBe('Thanks @Alice.Bsky.Social, @bob.example.com.')
    expect(
      normalizeBlueskyMentions(
        'Keep @alice@mastodon.social @alice.bsky.social@mastodon.social @alice.bsky.social@bsky.app.evil.com user@alice.bsky.social@bsky.app and https://example.com/?q=@alice.bsky.social@bsky.app'
      )
    ).toBe(
      'Keep @alice@mastodon.social @alice.bsky.social@mastodon.social @alice.bsky.social@bsky.app.evil.com user@alice.bsky.social@bsky.app and https://example.com/?q=@alice.bsky.social@bsky.app'
    )
  })

  it('produces valid mention facets when normalized text is passed to buildBlueskyFacets', async () => {
    vi.mocked(getPublicProfiles).mockResolvedValue([
      { did: 'did:plc:alice123', handle: 'alice.bsky.social' }
    ])
    const normalized = normalizeBlueskyMentions(
      '@alice.bsky.social@bsky.app nice post'
    )
    expect(normalized).toBe('@alice.bsky.social nice post')
    const facets = await buildBlueskyFacets(normalized)

    expect(getPublicProfiles).toHaveBeenCalledWith(['alice.bsky.social'])
    expect(facets).toHaveLength(1)
    expect(sliceFacet(normalized, facets[0].index)).toBe('@alice.bsky.social')
    expect(facets[0].features).toEqual([
      { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice123' }
    ])
  })
})
