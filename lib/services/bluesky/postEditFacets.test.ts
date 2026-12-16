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
