import { convertMarkdownText } from './convertMarkdownText'
import { getHashtags } from './getHashtags'

describe('getHashtags', () => {
  const host = 'test.llun.dev'
  const tag = (name: string, slug: string) => ({
    name,
    value: `https://${host}/tags/${slug}`
  })

  it.each([
    {
      description: 'extracts a single hashtag',
      text: 'Hello #world',
      expected: [tag('#world', 'world')]
    },
    {
      description: 'extracts multiple hashtags',
      text: '#hello world #test',
      expected: [tag('#hello', 'hello'), tag('#test', 'test')]
    },
    {
      description:
        'deduplicates hashtags by lowercase, keeping the first casing',
      text: '#Hello #hello #HELLO',
      expected: [tag('#Hello', 'hello')]
    },
    {
      description: 'returns an empty array when there are no hashtags',
      text: 'No hashtags here',
      expected: []
    },
    {
      description: 'keeps numbers and underscores in a hashtag',
      text: '#test_123',
      expected: [tag('#test_123', 'test_123')]
    },
    {
      description: 'does not match a bare hash symbol',
      text: '# not a tag',
      expected: []
    },
    {
      description: 'extracts a hashtag at the start of the text',
      text: '#first post',
      expected: [tag('#first', 'first')]
    },
    {
      description: 'extracts a hashtag at the end of the text',
      text: 'my post #last',
      expected: [tag('#last', 'last')]
    },
    {
      description: 'does not match hash fragments in URLs',
      text: 'Check https://example.com/page#section here',
      expected: []
    },
    {
      description: 'does not match hex color codes',
      text: 'color:#ff0000',
      expected: []
    },
    {
      description: 'extracts a hashtag after a newline',
      text: 'line one\n#tag',
      expected: [tag('#tag', 'tag')]
    },
    {
      description: 'does not match a short purely numeric hashtag',
      text: '#123',
      expected: []
    },
    {
      description: 'does not match a long purely numeric hashtag',
      text: '#456789',
      expected: []
    },
    {
      description:
        'matches a hashtag that starts with numbers but contains a letter',
      text: '#2024election',
      expected: [tag('#2024election', '2024election')]
    },
    {
      description: 'matches a hashtag that ends with numbers',
      text: '#covid19',
      expected: [tag('#covid19', 'covid19')]
    }
  ])('$description', ({ text, expected }) => {
    expect(getHashtags(text, host)).toEqual(expected)
  })

  it('accepts a full origin without double-prefixing the scheme', () => {
    expect(getHashtags('Hello #world', 'https://other.example')).toEqual([
      { name: '#world', value: 'https://other.example/tags/world' }
    ])
  })

  it.each([
    ['Ein #Eisvögel am See', ['#Eisvögel']],
    ['Ein #Eisvo\u0308gel am See', ['#Eisvögel']],
    ['#นก บิน', ['#นก']],
    ['ยาม #ค่ำ', ['#ค่ำ']],
    ['#日本語。#次', ['#日本語']],
    ['#日本語 #次', ['#日本語', '#次']],
    ['#café #CAFE\u0301', ['#café']],
    ['#हिन्दी', ['#हिन्दी']],
    ['#می\u200Cخواهم', ['#می\u200Cخواهم']],
    ['#コード・ラボ', ['#コード・ラボ']],
    // Before punctuation, an emoji and CJK punctuation.
    ['#Vögel, #Bäume. #Käfer! (#Öl)', ['#Vögel', '#Bäume', '#Käfer']],
    ['#Vögel🐦 #鳥、', ['#Vögel', '#鳥']],
    ['quote >#Vögel', ['#Vögel']],
    ['> #Vögel', ['#Vögel']],
    ['- #Vögel\n- #Bäume', ['#Vögel', '#Bäume']],
    ['**#Vögel** and _#Bäume_', ['#Vögel', '#Bäume']],
    ['[link](https://x.test/a)#Vögel', ['#Vögel']],
    // Mastodon's rule: a letter, or a separator inside.
    ['#1 #42 #_ #__', []],
    ['#___ #1_1', ['#___', '#1_1']],
    // Not tags.
    ['https://x.test/y#ä https://x.test/#ä', []],
    ['[ä](https://x.test/y#ä)', []],
    ['[#ä](https://x.test/y)', []],
    ['# Überschrift', []],
    ['## Überschrift', []],
    ['##ä', []],
    ['wort#ä ä#ä', []],
    ['`#ä`', []],
    ['```\n#ä\n```', []],
    ['\\#ä', []],
    ['#️⃣', []]
  ])(
    'reads %j as %j, and the rendered text links the same tags',
    (text, names) => {
      const hashtags = getHashtags(text, host)
      expect(hashtags.map(({ name }) => name)).toEqual(names)
      const hrefs = [
        ...convertMarkdownText(host)(text).matchAll(
          /<a href="([^"]+)" class="hashtag" rel="tag">/g
        )
      ].map((match) => match[1])
      expect([...new Set(hrefs)]).toEqual(hashtags.map(({ value }) => value))
      for (const href of hrefs) expect(new URL(href).href).toBe(href)
    }
  )

  it('stores a tag whose encoded address is too long without one', () => {
    const name = '鳥'.repeat(100)
    expect(getHashtags(`#${name}`, host)).toEqual([
      { name: `#${name}`, value: '' }
    ])
  })

  it('leaves out a name too long for the database', () => {
    expect(getHashtags(`#${'ä'.repeat(254)}`, host)).toHaveLength(1)
    expect(getHashtags(`#${'ä'.repeat(255)}`, host)).toEqual([])
  })

  it.each([
    { shape: 'hashes', unit: '#' },
    { shape: 'one endless name', unit: 'ä', prefix: '#' },
    { shape: 'digits', unit: '1', prefix: '#' },
    { shape: 'trailing separators', unit: '·', prefix: '#1' },
    { shape: 'hashes inside a word', unit: 'ä#' },
    { shape: 'hashes that start no name', unit: '#· ' }
  ])(
    'reads 100,000 characters of $shape in linear time',
    ({ unit, prefix = '' }) => {
      const text = prefix + unit.repeat(100_000 / unit.length)
      const started = performance.now()
      getHashtags(text, host)
      // A few milliseconds in one pass; a quadratic scan needs many seconds.
      expect(performance.now() - started).toBeLessThan(1500)
    }
  )
})
