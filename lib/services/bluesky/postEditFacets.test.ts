import {
  carryRecordFacets,
  keepRecordFacetShapes
} from '@/lib/services/bluesky/postEdit'

const bytes = (text: string) => new TextEncoder().encode(text).length

// A facet the way Bluesky's app writes it: with `$type` on the facet.
const appFacet = (
  text: string,
  covered: string,
  feature: Record<string, unknown>
) => {
  const start = bytes(text.slice(0, text.indexOf(covered)))
  return {
    $type: 'app.bsky.richtext.facet',
    index: { byteStart: start, byteEnd: start + bytes(covered) },
    features: [feature]
  }
}

// A facet the way our detector builds it.
const builtFacet = (
  text: string,
  covered: string,
  feature: Record<string, unknown>
) => {
  const start = bytes(text.slice(0, text.indexOf(covered)))
  return {
    index: { byteStart: start, byteEnd: start + bytes(covered) },
    features: [feature]
  }
}

const LINK = {
  $type: 'app.bsky.richtext.facet#link',
  uri: 'https://example.com/a-long-path'
}
const TAG = { $type: 'app.bsky.richtext.facet#tag', tag: 'foo-bar' }

describe('carryRecordFacets', () => {
  it('moves the record’s facets to where their text is now, keeping each object', () => {
    const before = 'Typo here example.com/a-lo… #foo-bar'
    const after = 'Fixed the typo, ไทย, example.com/a-lo… #foo-bar'
    const recordFacets = [
      appFacet(before, 'example.com/a-lo…', LINK),
      appFacet(before, '#foo-bar', TAG)
    ]
    // Our detector reads the tag as `foo` and the shortened link not at all.
    const built = [
      builtFacet(after, '#foo', {
        $type: 'app.bsky.richtext.facet#tag',
        tag: 'foo'
      })
    ]

    expect(carryRecordFacets(before, recordFacets, after, built)).toEqual([
      appFacet(after, 'example.com/a-lo…', LINK),
      appFacet(after, '#foo-bar', TAG)
    ])
  })

  it('uses the edit’s facets when the text of one of the record’s is gone', () => {
    const before = 'See https://example.com'
    const after = 'See nothing'
    const recordFacets = [appFacet(before, 'https://example.com', LINK)]

    expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([])
  })

  it('uses the edit’s facets when it adds one outside the record’s', () => {
    const before = 'See https://example.com'
    const after = 'See https://example.com and #new'
    const recordFacets = [appFacet(before, 'https://example.com', LINK)]
    const tag = { $type: 'app.bsky.richtext.facet#tag', tag: 'new' }
    const built = [
      builtFacet(after, 'https://example.com', LINK),
      builtFacet(after, '#new', tag)
    ]

    expect(carryRecordFacets(before, recordFacets, after, built)).toEqual(built)
  })

  it.each([
    [
      'a link given a path',
      'https://example.com',
      'https://example.com/post/1'
    ],
    ['a link given a longer domain', 'example.com', 'myexample.com'],
    ['a tag given a suffix', '#rust', '#rustlang']
  ])(
    'uses the edit’s facets for %s, so its old target is not kept',
    (_name, covered, lengthened) => {
      const before = `See ${covered} now`
      const after = `See ${lengthened} now`
      const recordFacets = [appFacet(before, covered, LINK)]
      const built = [
        builtFacet(after, lengthened, {
          $type: 'app.bsky.richtext.facet#link',
          uri: lengthened
        })
      ]

      expect(carryRecordFacets(before, recordFacets, after, built)).toEqual(
        built
      )
    }
  )

  it('uses the edit’s facets when a facet’s text is lengthened where the edit finds none', () => {
    // A mention whose new handle does not resolve gives no facet here.
    const before = 'Hi @alice.bsky.social and #rust'
    const after = 'Hi @alice.bsky.social.example and #rust'
    const mention = {
      $type: 'app.bsky.richtext.facet#mention',
      did: 'did:plc:alice'
    }
    const recordFacets = [
      appFacet(before, '@alice.bsky.social', mention),
      appFacet(before, '#rust', {
        $type: 'app.bsky.richtext.facet#tag',
        tag: 'rust'
      })
    ]
    const built = [
      builtFacet(after, '#rust', {
        $type: 'app.bsky.richtext.facet#tag',
        tag: 'rust'
      })
    ]

    expect(carryRecordFacets(before, recordFacets, after, built)).toEqual(built)
  })

  it.each([
    [
      'at a sentence end',
      'Thanks @alice.bsky.social.',
      'Thanks @alice.bsky.social.example',
      '@alice.bsky.social'
    ],
    [
      'mid-sentence',
      'Hi @alice.bsky.social. Bye',
      'Hi @alice.bsky.social.example Bye',
      '@alice.bsky.social'
    ],
    [
      'at its start',
      'See example.com now',
      'See myexample.com now',
      'example.com'
    ],
    [
      'as a query',
      'See example.com/a ok',
      'See example.com/a?ref=1 ok',
      'example.com/a'
    ],
    [
      'after a `!`',
      'See example.com/a ok',
      'See example.com/a!x ok',
      'example.com/a'
    ],
    ['after a `+`', 'See #foo-bar ok', 'See #foo-bar+baz ok', '#foo-bar'],
    [
      'with a letter',
      'see example.com/a x',
      'see example.com/aé',
      'example.com/a'
    ],
    [
      'through `?` and Japanese',
      'see example.com/a? x',
      'see example.com/a?日本',
      'example.com/a'
    ]
  ])(
    'uses the edit’s facets when text %s lengthens a facet the edit finds none for',
    (_name, before, after, covered) => {
      const recordFacets = [appFacet(before, covered, LINK)]

      expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([])
    }
  )

  it.each([
    ['in parentheses', 'See (example.com/a) ok', 'Do see (example.com/a) ok'],
    ['before a colon', 'Hi @bob.test: ok', 'Hello @bob.test: ok'],
    ['given a `!`', 'Great talk #foo-bar', 'Great talk #foo-bar!'],
    [
      'in parentheses given a `.`',
      'see (example.com/a)',
      'see (example.com/a).'
    ],
    ['before Japanese text', 'Hi @bob.testさん', 'Hi @bob.testさま']
  ])(
    'keeps a facet %s when the edit changes other text',
    (_name, before, after) => {
      const covered = before.includes('@')
        ? '@bob.test'
        : before.includes('#')
          ? '#foo-bar'
          : 'example.com/a'
      const recordFacets = [appFacet(before, covered, LINK)]

      expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([
        appFacet(after, covered, LINK)
      ])
    }
  )

  it('keeps a mention at a sentence end when the edit changes other text', () => {
    const before = 'Thanks @alice.bsky.social.'
    const after = 'Thanks a lot @alice.bsky.social.'
    const recordFacets = [appFacet(before, '@alice.bsky.social', LINK)]

    expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([
      appFacet(after, '@alice.bsky.social', LINK)
    ])
  })

  it('carries a tag Bluesky read without the trailing `_` ours keeps', () => {
    const before = 'x #foo_ y'
    const after = 'xx #foo_ y'
    const tag = { $type: 'app.bsky.richtext.facet#tag', tag: 'foo' }
    const recordFacets = [appFacet(before, '#foo', tag)]
    const built = [
      builtFacet(after, '#foo_', {
        $type: 'app.bsky.richtext.facet#tag',
        tag: 'foo_'
      })
    ]

    expect(carryRecordFacets(before, recordFacets, after, built)).toEqual([
      appFacet(after, '#foo', tag)
    ])
  })

  it('keeps a facet on the same occurrence of text that stands twice', () => {
    const before = 'Read docs. I like docs'
    const after = 'Please read docs. I like docs'
    const second = bytes('Read docs. I like ')
    const recordFacets = [
      {
        $type: 'app.bsky.richtext.facet',
        index: { byteStart: second, byteEnd: second + bytes('docs') },
        features: [LINK]
      }
    ]

    expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([
      {
        ...recordFacets[0],
        index: {
          byteStart: bytes('Please read docs. I like '),
          byteEnd: bytes('Please read docs. I like docs')
        }
      }
    ])
  })

  it('uses the edit’s facets when an occurrence of the facet’s text is gone', () => {
    const before = 'Read the docs. I like docs'
    const after = 'I like docs'
    const recordFacets = [appFacet(before, 'docs', LINK)]

    expect(carryRecordFacets(before, recordFacets, after, [])).toEqual([])
  })
})

describe('keepRecordFacetShapes', () => {
  const recordFacets = [
    appFacet('See https://example.com', 'https://example.com', LINK)
  ]

  it('keeps the record’s facet with its new range when the features match', () => {
    const built = [
      builtFacet('Now see https://example.com', 'https://example.com', LINK)
    ]
    expect(keepRecordFacetShapes(recordFacets, built)).toEqual([
      { ...recordFacets[0], index: built[0].index }
    ])
  })

  it('leaves a changed feature, or a different count, as built', () => {
    const changed = [
      builtFacet('See https://example.org', 'https://example.org', {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://example.org'
      })
    ]
    expect(keepRecordFacetShapes(recordFacets, changed)).toEqual(changed)
    const more = [...changed, ...changed]
    expect(keepRecordFacetShapes(recordFacets, more)).toEqual(more)
  })
})
