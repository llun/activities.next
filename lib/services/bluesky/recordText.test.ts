import {
  blueskyEmbedLinksHtml,
  blueskyPostToHtml
} from '@/lib/services/bluesky/records'
import { blueskyStatusHtmlToRecordText } from '@/lib/utils/text/storedHtmlToPlainText'

const POST_URL = 'https://bsky.app/profile/did:plc:abc/post/3kpost'

// How records.ts stores a Bluesky post's text.
const stored = (text: string, facets: unknown[], embed?: unknown) => {
  const postHtml = blueskyPostToHtml(text, facets)
  return postHtml + blueskyEmbedLinksHtml(embed, POST_URL, postHtml)
}

const quote = {
  $type: 'app.bsky.embed.record#view',
  record: {
    $type: 'app.bsky.embed.record#viewRecord',
    uri: 'at://did:plc:abc/app.bsky.feed.post/3kxyz'
  }
}
const card = {
  $type: 'app.bsky.embed.external#view',
  external: { uri: 'https://example.com/a', title: 'Example' }
}
const video = { $type: 'app.bsky.embed.video#view' }
const link = (start: number, end: number, uri: string) => ({
  index: { byteStart: start, byteEnd: end },
  features: [{ $type: 'app.bsky.richtext.facet#link', uri }]
})

describe('blueskyStatusHtmlToRecordText', () => {
  it('gives back the record’s text, a shortened link as it shows', () => {
    const text = 'Fixed <it> & see example.com/a-lo...\nNext line'
    const start = new TextEncoder().encode('Fixed <it> & see ').length
    const facets = [
      link(
        start,
        start + 'example.com/a-lo...'.length,
        'https://example.com/a-long-path'
      )
    ]

    expect(blueskyStatusHtmlToRecordText(stored(text, facets))).toBe(text)
  })

  it.each([
    ['a quote', quote],
    ['a link card not in the text', card],
    ['a video with no poster', video]
  ])('leaves out the link added for %s', (_name, embed) => {
    expect(
      blueskyStatusHtmlToRecordText(stored('Hello world', [], embed))
    ).toBe('Hello world')
  })

  it.each([
    ['a quote', quote],
    ['a video with no poster', video],
    ['a link card', card],
    [
      'an untitled link card',
      { ...card, external: { uri: 'https://example.com/a' } }
    ]
  ])('is empty for a post with no text and %s', (_name, embed) => {
    expect(blueskyStatusHtmlToRecordText(stored('', [], embed))).toBe('')
  })

  it('keeps a post whose whole text is one link', () => {
    const text = 'https://example.com/a'
    expect(
      blueskyStatusHtmlToRecordText(
        stored(text, [link(0, text.length, text)], card)
      )
    ).toBe(text)
  })

  it('keeps text that reads like an embed’s link', () => {
    const text = 'Quoted post'
    expect(
      blueskyStatusHtmlToRecordText(
        stored(text, [link(0, text.length, 'https://example.com/q')], quote)
      )
    ).toBe(text)
  })
})
