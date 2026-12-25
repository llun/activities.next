import { TEST_DOMAIN } from '@/lib/stub/const'

import {
  MENTION_GLOBAL_REGEX,
  convertMarkdownText
} from './convertMarkdownText'

describe('convertMarkdownText', () => {
  it('detect links in the text and cut the text short', async () => {
    expect(
      convertMarkdownText(TEST_DOMAIN)(
        'Youtube video with time tag https://youtu.be/ODh4cTITV_Y?si=jvQSOW0ecDYC8dLD&t=186'
      )
    ).toEqual(
      '<p>Youtube video with time tag <a href="https://youtu.be/ODh4cTITV_Y?si=jvQSOW0ecDYC8dLD&t=186" target="_blank" rel="noopener noreferrer">youtu.be/ODh4cTITV_Y?si=jvQSOW…</a></p>'
    )
    expect(
      convertMarkdownText(TEST_DOMAIN)(
        'Test linkify string https://www.llun.me/posts/dev/2023-01-07-my-wrong-assumptions-with-activity-pub/ with url'
      )
    ).toEqual(
      '<p>Test linkify string <a href="https://www.llun.me/posts/dev/2023-01-07-my-wrong-assumptions-with-activity-pub/" target="_blank" rel="noopener noreferrer">llun.me/posts/dev/2023-01-07-m…</a> with url</p>'
    )
  })

  it('detect mention and convert to link', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('@test1@somewhere.test')).toEqual(
      `<p><span class="h-card"><a href="https://${TEST_DOMAIN}/@test1@somewhere.test" target="_blank" class="u-url mention">@<span>test1</span></a></span></p>`
    )
  })

  it('links multiple mentions with user url', async () => {
    const message = convertMarkdownText(TEST_DOMAIN)(
      'With multiple mentions @test1@somewhere.test and @test2@llun.test tags'
    )
    expect(message).toEqual(
      `<p>With multiple mentions <span class="h-card"><a href="https://${TEST_DOMAIN}/@test1@somewhere.test" target="_blank" class="u-url mention">@<span>test1</span></a></span> and <span class="h-card"><a href="https://${TEST_DOMAIN}/@test2@llun.test" target="_blank" class="u-url mention">@<span>test2</span></a></span> tags</p>`
    )
  })

  it('should not convert invalid mention to link', async () => {
    expect(
      convertMarkdownText(TEST_DOMAIN)('With invalid mention @@something')
    ).toEqual(`<p>With invalid mention @@something</p>`)

    expect(
      convertMarkdownText(TEST_DOMAIN)('@something@ is invalid mention')
    ).toEqual(`<p>@something@ is invalid mention</p>`)

    expect(
      convertMarkdownText(TEST_DOMAIN)(
        'Invalid is in the middle @something@ of the text'
      )
    ).toEqual(`<p>Invalid is in the middle @something@ of the text</p>`)
  })

  it('detect hashtag and convert to link', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('Hello #world')).toEqual(
      `<p>Hello <a href="https://${TEST_DOMAIN}/tags/world" class="hashtag" rel="tag">#<span>world</span></a></p>`
    )
  })

  it('links multiple hashtags', () => {
    const message = convertMarkdownText(TEST_DOMAIN)('#hello and #world tags')
    expect(message).toEqual(
      `<p><a href="https://${TEST_DOMAIN}/tags/hello" class="hashtag" rel="tag">#<span>hello</span></a> and <a href="https://${TEST_DOMAIN}/tags/world" class="hashtag" rel="tag">#<span>world</span></a> tags</p>`
    )
  })

  it('lowercases hashtag URLs', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('#CamelCase')).toEqual(
      `<p><a href="https://${TEST_DOMAIN}/tags/camelcase" class="hashtag" rel="tag">#<span>CamelCase</span></a></p>`
    )
  })

  it('handles mention and hashtag together', () => {
    const message = convertMarkdownText(TEST_DOMAIN)('@user@example.com #topic')
    expect(message).toContain('class="u-url mention"')
    expect(message).toContain('class="hashtag"')
  })

  it('links hashtag followed by punctuation', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('#tag, and more')).toContain(
      `<a href="https://${TEST_DOMAIN}/tags/tag" class="hashtag" rel="tag">#<span>tag</span></a>, and more`
    )
    expect(convertMarkdownText(TEST_DOMAIN)('#tag.')).toContain(
      `<a href="https://${TEST_DOMAIN}/tags/tag" class="hashtag" rel="tag">#<span>tag</span></a>.`
    )
  })

  it('does not link purely numeric hashtags', () => {
    const result = convertMarkdownText(TEST_DOMAIN)('#123')
    expect(result).not.toContain('class="hashtag"')
  })

  it('links hashtags with numbers and at least one letter', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('#covid19')).toContain(
      `<a href="https://${TEST_DOMAIN}/tags/covid19" class="hashtag" rel="tag">#<span>covid19</span></a>`
    )
  })

  it('links mentions on hyphenated domains instead of mailto links', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('@bob@my-server.social')).toEqual(
      `<p><span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@my-server.social" target="_blank" class="u-url mention">@<span>bob</span></a></span></p>`
    )
  })

  it('links mentions followed by punctuation, apostrophe, or closing parenthesis', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('hi @bob@example.com.')).toEqual(
      `<p>hi <span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@example.com" target="_blank" class="u-url mention">@<span>bob</span></a></span>.</p>`
    )
    expect(convertMarkdownText(TEST_DOMAIN)('@bob@example.com, hello')).toEqual(
      `<p><span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@example.com" target="_blank" class="u-url mention">@<span>bob</span></a></span>, hello</p>`
    )
    expect(
      convertMarkdownText(TEST_DOMAIN)("@bob@my-server.social's post")
    ).toEqual(
      `<p><span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@my-server.social" target="_blank" class="u-url mention">@<span>bob</span></a></span>&#39;s post</p>`
    )
    expect(
      convertMarkdownText(TEST_DOMAIN)('(ask @bob@my-server.social)')
    ).toEqual(
      `<p>(ask <span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@my-server.social" target="_blank" class="u-url mention">@<span>bob</span></a></span>)</p>`
    )
    expect(convertMarkdownText(TEST_DOMAIN)('(@bob@my-server.social)')).toEqual(
      `<p>(<span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@my-server.social" target="_blank" class="u-url mention">@<span>bob</span></a></span>)</p>`
    )
  })

  it('allows inner dots and hyphens in usernames but not trailing punctuation', () => {
    expect(
      convertMarkdownText(TEST_DOMAIN)('hi @alice.smith@my-server.social.')
    ).toEqual(
      `<p>hi <span class="h-card"><a href="https://${TEST_DOMAIN}/@alice.smith@my-server.social" target="_blank" class="u-url mention">@<span>alice.smith</span></a></span>.</p>`
    )
    expect(
      convertMarkdownText(TEST_DOMAIN)('hi @alice-smith@my-server.social,')
    ).toEqual(
      `<p>hi <span class="h-card"><a href="https://${TEST_DOMAIN}/@alice-smith@my-server.social" target="_blank" class="u-url mention">@<span>alice-smith</span></a></span>,</p>`
    )
    expect(convertMarkdownText(TEST_DOMAIN)('hi @alice.')).toEqual(
      `<p>hi <span class="h-card"><a href="https://${TEST_DOMAIN}/@alice" target="_blank" class="u-url mention">@<span>alice</span></a></span>.</p>`
    )
  })

  // The page and the people notified read the same words as mentions.
  it.each([
    ['.@bob@my-server.social hi', ['@bob@my-server.social']],
    ['-@bob', ['@bob']],
    ['so _@bob hello_ all', ['@bob']],
    ['**@bob@my-server.social**', ['@bob@my-server.social']],
    ['Thanks _@bob@example.com_ all', ['@bob@example.com']],
    ['こんにちは @bob@example.comさん、', ['@bob@example.com']],
    ['@bobさん', ['@bob']],
    ['ขอบคุณ@bob@example.comมาก', ['@bob@example.com']],
    ['@bob@example.comと@carol@y.test', ['@bob@example.com', '@carol@y.test']],
    ['@bob@example.例え', []],
    ['@bob@例え.jp', []],
    ['foo_@example.com', []],
    ['https://my-server.social/@bob', []],
    ['see my-server.social/@bob', []],
    ['@bob\u00e9', []],
    ['@@bob', []],
    ['me@example.com', []],
    ['@bob@my_server', []],
    ['@john.doe@m\u00fcnchen.de', []],
    ['@john-doe@bad_host', []],
    ['@john.doe@', []],
    ['@bob@social.example.\u0440\u0444', []],
    ['@bob@example.com... or @alice-', ['@bob@example.com', '@alice']]
  ])('reads the same mentions in %s as getMentions does', (text, expected) => {
    const linked = Array.from(
      convertMarkdownText(TEST_DOMAIN)(text).matchAll(
        /href="[^"]*\/([^"]+)"[^>]*class="u-url mention"/g
      ),
      ([, handle]) => handle
    )
    const found = Array.from(
      text.matchAll(MENTION_GLOBAL_REGEX),
      ([handle]) => handle
    )
    expect(linked).toEqual(expected)
    expect(found).toEqual(expected)
  })

  it('links two mentions in a row', () => {
    expect(
      convertMarkdownText(TEST_DOMAIN)('@alice@one.test @bob@two-server.test')
    ).toEqual(
      `<p><span class="h-card"><a href="https://${TEST_DOMAIN}/@alice@one.test" target="_blank" class="u-url mention">@<span>alice</span></a></span> <span class="h-card"><a href="https://${TEST_DOMAIN}/@bob@two-server.test" target="_blank" class="u-url mention">@<span>bob</span></a></span></p>`
    )
  })

  it('does not treat e-mail addresses as mentions', () => {
    expect(convertMarkdownText(TEST_DOMAIN)('me@example.com')).toEqual(
      '<p><a href="mailto:me@example.com" target="_blank" rel="noopener noreferrer">me@example.com</a></p>'
    )
    expect(convertMarkdownText(TEST_DOMAIN)('a.b@c-d.com')).toEqual(
      '<p><a href="mailto:a.b@c-d.com" target="_blank" rel="noopener noreferrer">a.b@c-d.com</a></p>'
    )
    expect(convertMarkdownText(TEST_DOMAIN)('x@y@z')).toEqual('<p>x@y@z</p>')
  })

  it('does not convert mentions or hashtags inside links or code spans', () => {
    const linkResult = convertMarkdownText(TEST_DOMAIN)(
      'See [profile of @bob@my-server.social #topic](https://example.com)'
    )
    expect(linkResult).not.toContain('class="u-url mention"')
    expect(linkResult).not.toContain('class="hashtag"')
    expect(linkResult).toEqual(
      '<p>See <a href="https://example.com" target="_blank" rel="noopener noreferrer">profile of @bob@my-server.social #topic</a></p>'
    )

    const codeResult = convertMarkdownText(TEST_DOMAIN)(
      'Use `@bob@my-server.social` and `#topic` in code'
    )
    expect(codeResult).not.toContain('class="u-url mention"')
    expect(codeResult).not.toContain('class="hashtag"')
    expect(codeResult).toEqual(
      '<p>Use <code>@bob@my-server.social</code> and <code>#topic</code> in code</p>'
    )
  })

  it('builds hashtag links on the passed domain and escapes host characters', () => {
    expect(convertMarkdownText('other.example')('Hello #world')).toEqual(
      '<p>Hello <a href="https://other.example/tags/world" class="hashtag" rel="tag">#<span>world</span></a></p>'
    )
    expect(
      convertMarkdownText('http://localhost:3000')('Hello #world')
    ).toEqual(
      '<p>Hello <a href="http://localhost:3000/tags/world" class="hashtag" rel="tag">#<span>world</span></a></p>'
    )
    expect(convertMarkdownText('bad"host')('Hello #world')).toContain(
      'href="https://bad&quot;host/tags/world"'
    )
  })
})
