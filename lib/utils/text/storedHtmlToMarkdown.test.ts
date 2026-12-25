import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'
import { EMOJI_SHORTCODE_REGEX } from '@/lib/utils/text/getEmojiTags'

import {
  MAX_MARKDOWN_HTML_LENGTH,
  getEditableText,
  looksLikeStoredHtml,
  storedHtmlToMarkdown
} from './storedHtmlToMarkdown'

const HOST = 'llun.test'
const renderMarkdown = convertMarkdownText(HOST)

const MASTODON_MENTION_HTML =
  '<p>Hi <span class="h-card"><a href="https://mastodon.social/@bob" class="u-url mention">@<span>bob</span></a></span> there</p>'

describe('looksLikeStoredHtml', () => {
  it.each([
    {
      description: 'an imported Mastodon post',
      text: '<p>Hello <a href="https://mastodon.social/@bob" class="u-url mention">@<span>bob</span></a></p><p>Second</p>'
    },
    {
      description: 'paragraphs with a br',
      text: '<p>First line<br />second &amp; more</p><p>Next paragraph</p>'
    },
    {
      description: 'rendered Markdown with a list',
      text: renderMarkdown('Intro\n\n- one\n- two\n\n> quoted')
    },
    {
      description: 'rendered Markdown with a code block',
      text: renderMarkdown('Code:\n\n```\nline one\nline two\n```')
    },
    {
      description: 'rendered Markdown with line breaks',
      text: renderMarkdown('Line one\nLine two')
    },
    {
      description: 'rendered Markdown ending with a rule',
      text: renderMarkdown('Before\n\n---')
    },
    {
      description: 'rendered Markdown starting with a rule',
      text: renderMarkdown('---\n\nAfter')
    },
    {
      description: 'a self-closed rule at the end',
      text: '<p>Before</p><hr />'
    },
    {
      description: 'a rendered table',
      text: renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |')
    },
    {
      description: 'rendered Markdown ending with a table',
      text: renderMarkdown('Intro\n\n| a | b |\n| - | - |\n| 1 | 2 |')
    }
  ])('reads $description as stored HTML', ({ text }) => {
    expect(looksLikeStoredHtml(text)).toBe(true)
  })

  it.each([
    {
      description: 'Markdown starting with a br',
      text: '<br>\n- item one\n- item two'
    },
    {
      description: 'Markdown starting with a span',
      text: '<span>Note</span> about\n- this'
    },
    {
      description: 'Markdown starting with a link',
      text: '<a href="https://example.com">site</a> is **up**'
    },
    {
      description: 'Markdown inside a div',
      text: '<div>\n- item one\n- item two\n</div>'
    },
    {
      description: 'Markdown with a paragraph tag and more lines',
      text: '<p>Intro</p>\nthen **bold**\n<p>end</p>'
    },
    {
      description: 'angle brackets in text',
      text: 'Use **bold** and 1 < 2 > 0\n\n<not a tag'
    },
    { description: 'plain text', text: 'Just words' }
  ])('keeps $description as Markdown', ({ text }) => {
    expect(looksLikeStoredHtml(text)).toBe(false)
  })
})

describe('getEditableText', () => {
  it('keeps a Markdown note that starts with raw HTML as written', () => {
    const text = '<br>\n- item one\n- item two'
    expect(getEditableText({ type: 'Note', text })).toBe(text)
  })

  it('turns a note stored as HTML into Markdown', () => {
    expect(
      getEditableText({
        type: 'Note',
        text: '<p>First line<br />second &amp; more</p><p>Next paragraph</p>'
      })
    ).toBe('First line\nsecond & more\n\nNext paragraph')
  })

  it('turns a poll stored as HTML back into its Markdown', () => {
    expect(
      getEditableText({
        type: 'Poll',
        text: renderMarkdown('Which **one**?\n\n- tea\n- coffee')
      })
    ).toBe('Which **one**?\n\n- tea\n- coffee')
  })

  it('keeps the line breaks of a poll an older edit stored as Markdown', () => {
    const text = 'Line one\nLine two\n\n- tea'
    expect(getEditableText({ type: 'Poll', text })).toBe(text)
  })

  it('keeps a local mention as its author wrote it', () => {
    expect(
      getEditableText(
        { type: 'Poll', text: renderMarkdown('Hi @alice and @bob') },
        { localHost: HOST }
      )
    ).toBe('Hi @alice and @bob')
  })

  it("qualifies a mention link to another server's /@user", () => {
    expect(
      getEditableText(
        { type: 'Note', text: MASTODON_MENTION_HTML },
        { localHost: HOST }
      )
    ).toBe('Hi @bob@mastodon.social there')
  })

  it('keeps the server of a remote mention from its link', () => {
    expect(getEditableText({ type: 'Note', text: MASTODON_MENTION_HTML })).toBe(
      'Hi @bob@mastodon.social there'
    )
  })

  it('keeps the server of a mention linked by actor id', () => {
    expect(
      getEditableText({
        type: 'Note',
        text: '<p><a href="https://misskey.example/users/carol" class="u-url mention">@carol</a></p>'
      })
    ).toBe('@carol@misskey.example')
  })

  it("prefers the status's mention tag for the handle", () => {
    expect(
      getEditableText({
        type: 'Note',
        text: '<p>Hi <a href="https://social.example.com/@bob" class="u-url mention">@<span>bob</span></a> there</p>',
        tags: [
          {
            type: 'mention',
            name: '@bob@example.com',
            value: 'https://social.example.com/users/bob'
          }
        ]
      })
    ).toBe('Hi @bob@example.com there')
  })

  it("keeps this server's own full-handle mention link", () => {
    expect(
      getEditableText({
        type: 'Poll',
        text: renderMarkdown('Hi @bob@mastodon.social')
      })
    ).toBe('Hi @bob@mastodon.social')
  })

  it('keeps the visible text of a mention link with no profile path', () => {
    expect(
      getEditableText({
        type: 'Note',
        text: '<p><a href="https://example.com/profile?id=1" class="mention">@dan</a></p>'
      })
    ).toBe('@dan')
  })
})

describe('storedHtmlToMarkdown', () => {
  it.each([
    {
      construct: 'bold and emphasis',
      html: '<p><strong>bold</strong>, <b>b</b>, <em>em</em> and <i>i</i></p>',
      markdown: '**bold**, **b**, *em* and *i*'
    },
    {
      construct: 'strikethrough',
      html: '<p>was <del>wrong</del></p>',
      markdown: 'was ~~wrong~~'
    },
    {
      construct: 'spaces inside a bold span',
      html: '<p>a<strong> b </strong>c</p>',
      markdown: 'a **b** c'
    },
    {
      construct: 'a bullet list',
      html: '<ul>\n<li>one</li>\n<li>two</li>\n</ul>',
      markdown: '- one\n- two'
    },
    {
      construct: 'a numbered list with a start',
      html: '<ol start="3">\n<li>three</li>\n<li>four</li>\n</ol>',
      markdown: '3. three\n4. four'
    },
    {
      construct: 'a nested list',
      html: '<ul>\n<li>one<ul>\n<li>inner</li>\n</ul>\n</li>\n</ul>',
      markdown: '- one\n  - inner'
    },
    {
      construct: 'a task list',
      html: '<ul>\n<li><input checked="" disabled="" type="checkbox"> done</li>\n<li><input disabled="" type="checkbox"> todo</li>\n</ul>',
      markdown: '- [x] done\n- [ ] todo'
    },
    {
      construct: 'a quote over two lines',
      html: '<blockquote>\n<p>quoted<br>again</p>\n</blockquote>\n<p>after</p>',
      markdown: '> quoted\n> again\n\nafter'
    },
    {
      construct: 'a fenced code block',
      html: '<pre><code class="language-js">const a = 1 &lt; 2\n\nreturn *a*\n</code></pre>',
      markdown: '```js\nconst a = 1 < 2\n\nreturn *a*\n```'
    },
    {
      construct: 'a code block holding a fence',
      html: '<pre><code>```\n</code></pre>',
      markdown: '````\n```\n````'
    },
    {
      construct: 'inline code',
      html: '<p>run <code>a*b_c</code> and <code>x`y</code></p>',
      markdown: 'run `a*b_c` and ``x`y``'
    },
    {
      construct: 'a link with a label',
      html: '<p>see <a href="https://example.com/x" target="_blank">the docs</a>.</p>',
      markdown: 'see [the docs](https://example.com/x).'
    },
    {
      construct: 'a link with parentheses',
      html: '<p><a href="https://en.wikipedia.org/wiki/Foo_(bar)">Foo</a></p>',
      markdown: '[Foo](<https://en.wikipedia.org/wiki/Foo_(bar)>)'
    },
    {
      construct: 'a link whose label is its URL',
      html: '<p>at <a href="https://example.com/a_very_long_path_that_exceeds_thirty_chars">example.com/a_very_long_path_t…</a></p>',
      markdown:
        'at https://example.com/a_very_long_path_that_exceeds_thirty_chars'
    },
    {
      construct: 'mentions and a hashtag',
      html: '<p><span class="h-card"><a href="https://llun.test/@bob@mastodon.social" class="u-url mention">@<span>bob</span></a></span> <a href="/tags/snake_tag" class="hashtag" rel="tag">#<span>snake_tag</span></a></p>',
      markdown: '@bob@mastodon.social #snake_tag'
    },
    {
      construct: 'a heading and a rule',
      html: '<h2>Title</h2>\n<hr>\n<p>body</p>',
      markdown: '## Title\n\n---\n\nbody'
    },
    {
      construct: 'paragraphs and line breaks',
      html: '<p>one<br>two</p>\n<p>three</p>',
      markdown: 'one\ntwo\n\nthree'
    }
  ])('writes $construct as Markdown', ({ html, markdown }) => {
    expect(storedHtmlToMarkdown(html)).toBe(markdown)
  })

  it.each([
    {
      text: 'inline markers',
      html: '<p>2*3 [x] a `b` ~c~ \\ _lead snake_case</p>',
      markdown: '2\\*3 \\[x\\] a \\`b\\` \\~c\\~ \\\\ \\_lead snake_case'
    },
    {
      text: 'a decoded tag and entity',
      html: '<p>&lt;b&gt;bold&lt;/b&gt; &amp;amp; 1 &lt; 2 R&amp;D</p>',
      markdown: '\\<b>bold\\</b> \\&amp; 1 < 2 R&D'
    },
    {
      text: 'line-start markers',
      html: '<p># not a heading<br>&gt; not a quote<br>- not a list<br>1. not a list<br>---<br>| not a row</p>',
      markdown:
        '\\# not a heading\n\\> not a quote\n\\- not a list\n1\\. not a list\n\\---\n\\| not a row'
    }
  ])('escapes $text', ({ html, markdown }) => {
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe(markdown)
    // …so rendering it again shows the same text, not markup.
    expect(renderMarkdown(result)).toBe(html)
  })

  it.each([
    'Line one\nLine two\n\nSecond **bold** *em* ~~del~~ `co*de`',
    'Hi @alice and @bob@mastodon.social #Tag, see [docs](https://example.com/x) and https://example.com/a_very_long_path_that_exceeds_thirty_chars',
    '- one\n- two\n  - nested\n\n1. a\n2. b\n\n3. c',
    '> quote line\n> second\n\nafter',
    '```js\nconst a = 1 < 2\n```\n\ntext',
    '# Heading\n\n---\n\n- [x] done\n- [ ] todo',
    '\\*not em\\* \\# x \\<b> 1 < 2 a\\_b &lt;i&gt;'
  ])('renders %j the same after a round trip', (markdown) => {
    const html = renderMarkdown(markdown)
    const editable = getEditableText(
      { type: 'Poll', text: html },
      { localHost: HOST }
    )
    expect(renderMarkdown(editable)).toBe(html)
  })

  // The mentions and tags a status can carry, as its author typed them: the
  // edit box shows the same text back, not a rewritten handle.
  it.each([
    'Hi @bob@my-server.social',
    'hi @bob@example.com. and @bob@example.com, hello',
    'Hello #world.',
    "@bob@my-server.social's post",
    '(ask @bob@my-server.social) and (@bob@my-server.social)',
    '@alice@one.test @bob@two-server.test',
    'See [profile of @bob@my-server.social](https://example.com) and https://my-server.social/@bob',
    'Use `@bob@my-server.social` in code',
    'Contact me@example.com or a.b@c-d.com or x@y@z'
  ])('keeps %j as the text its author typed', (markdown) => {
    const html = renderMarkdown(markdown)
    const editable = getEditableText(
      { type: 'Poll', text: html },
      { localHost: HOST }
    )
    expect(editable).toBe(markdown)
    expect(renderMarkdown(editable)).toBe(html)
  })

  it('round-trips an old stored relative hashtag link back to #tag and absolute HTML', () => {
    const oldHtml =
      '<p>Old <a href="/tags/world" class="hashtag" rel="tag">#<span>world</span></a>.</p>'
    const editable = getEditableText(
      { type: 'Poll', text: oldHtml },
      { localHost: HOST }
    )
    expect(editable).toBe('Old #world.')
    expect(renderMarkdown(editable)).toBe(
      `<p>Old <a href="https://${HOST}/tags/world" class="hashtag" rel="tag">#<span>world</span></a>.</p>`
    )
  })

  it('writes a Mastodon hashtag that starts a line as a hashtag', () => {
    const html =
      '<p><a href="https://mastodon.social/tags/foo" class="mention hashtag" rel="tag">#<span>foo</span></a> rocks</p>'
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe('#foo rocks')
    expect(renderMarkdown(result)).toBe(
      `<p><a href="https://${HOST}/tags/foo" class="hashtag" rel="tag">#<span>foo</span></a> rocks</p>`
    )
  })

  it.each([
    '[a *b* _c_ [1] x](https://example.com/x)',
    '[snake_case **not bold** `code`](https://example.com/x)',
    '[a \\[ b](https://example.com/x)'
  ])('keeps the link label of %j as it shows', (markdown) => {
    const html = renderMarkdown(markdown)
    const editable = storedHtmlToMarkdown(html)
    // Brackets come back as entities: the same visible text.
    const visibleBrackets = (text: string) =>
      text.replaceAll('&#91;', '[').replaceAll('&#93;', ']')
    expect(visibleBrackets(renderMarkdown(editable))).toBe(html)
    // …and again, so a poll edited twice does not gain escapes.
    expect(storedHtmlToMarkdown(renderMarkdown(editable))).toBe(editable)
  })

  it('writes a link label as its visible text', () => {
    const html =
      '<p><a href="https://example.com/x">see &lt;b&gt; <b>bold</b> [1] back\\</a></p>'
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe(
      '[see &lt;b> bold &#91;1&#93; back&#92;](https://example.com/x)'
    )
    expect(renderMarkdown(result)).toBe(
      '<p><a href="https://example.com/x" target="_blank" rel="noopener noreferrer">see &lt;b> bold &#91;1&#93; back&#92;</a></p>'
    )
    expect(storedHtmlToMarkdown(renderMarkdown(result))).toBe(result)
  })

  it.each([
    'https://en.wikipedia.org/wiki/Washington,_D.C.',
    'https://en.wikipedia.org/wiki/Yahoo!',
    'https://x.test/a_',
    'https://x.test/a)'
  ])('keeps an href ending in punctuation whole (%s)', (href) => {
    const html = `<p>see <a href="${href}">${href}</a> now</p>`
    const result = storedHtmlToMarkdown(html)
    expect(result).not.toContain(`see ${href} now`)
    expect(renderMarkdown(result)).toContain(`href="${href}"`)
    expect(storedHtmlToMarkdown(renderMarkdown(result))).toBe(result)
  })

  it('writes every backslash in a link label as an entity', () => {
    const html = '<p><a href="https://example.com/x">C:\\dir a\\*b</a></p>'
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe('[C:&#92;dir a&#92;*b](https://example.com/x)')
    expect(storedHtmlToMarkdown(renderMarkdown(result))).toBe(result)
  })

  it.each([
    {
      construct: 'bold before a letter after punctuation',
      html: '<p><strong>foo.</strong>bar</p>',
      markdown: '<strong>foo.</strong>bar'
    },
    {
      construct: 'CJK bold ending with a full stop',
      html: '<p><strong>重要。</strong>次</p>',
      markdown: '<strong>重要。</strong>次'
    },
    {
      construct: 'emphasis and strike next to punctuation',
      html: '<p>a<em>(x)</em>y and <del>gone.</del>ok</p>',
      markdown: 'a<em>(x)</em>y and <del>gone.</del>ok'
    },
    {
      construct: 'emphasis inside a span before a letter',
      html: '<p>see <span><em>x.</em></span>y</p>',
      markdown: 'see <em>x.</em>y'
    },
    {
      construct: 'bold punctuation before a space',
      html: '<p><strong>Note:</strong> text</p>',
      markdown: '**Note:** text'
    },
    {
      construct: 'bold inside a word',
      html: '<p>un<strong>believ</strong>able</p>',
      markdown: 'un**believ**able'
    }
  ])('keeps $construct', ({ html, markdown }) => {
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe(markdown)
    expect(renderMarkdown(result)).toBe(
      html.replace('<span><em>x.</em></span>', '<em>x.</em>')
    )
  })

  it('writes a custom emoji as its shortcode, apart from a word beside it', () => {
    expect(
      storedHtmlToMarkdown(
        '<p>Hi <img class="emoji" alt=":blob:" src="https://x.test/blob.png" draggable="false"> there<img class="emoji" alt=":cat:" src="https://x.test/cat.png"><img class="emoji" alt=":dog:" src="https://x.test/dog.png">s</p>'
      )
    ).toBe('Hi :blob: there :cat: :dog: s')
  })

  it.each([
    {
      html: '<p>a <img class="emoji" alt=":_blob:" src="https://x.test/b.png"> and <img class="emoji" alt=":blob_cat:" src="https://x.test/c.png">!</p>',
      markdown: 'a :_blob: and :blob_cat:!',
      shortcodes: ['_blob', 'blob_cat']
    },
    {
      html: '<p>typed :_blob: and :blob_cat: here</p>',
      markdown: 'typed :_blob: and :blob_cat: here',
      shortcodes: ['_blob', 'blob_cat']
    }
  ])(
    'keeps the shortcodes in $markdown for the save path to find',
    ({ html, markdown, shortcodes }) => {
      const result = storedHtmlToMarkdown(html)
      expect(result).toBe(markdown)
      expect(
        Array.from(result.matchAll(EMOJI_SHORTCODE_REGEX), (match) => match[1])
      ).toEqual(shortcodes)
      expect(renderMarkdown(result)).toBe(`<p>${markdown}</p>`)
    }
  )

  it('still escapes an emoji alt that is not a shortcode', () => {
    expect(
      storedHtmlToMarkdown(
        '<p><img class="emoji" alt="_x_ *y*" src="https://x.test/x.png"></p>'
      )
    ).toBe('\\_x\\_ \\*y\\*')
  })

  it('sets a bare URL apart from the text before it', () => {
    expect(
      storedHtmlToMarkdown(
        '<p>see:<a href="https://x.test/a">https://x.test/a</a> (<a href="https://x.test/b">x.test/b</a>)</p>'
      )
    ).toBe('see: https://x.test/a (https://x.test/b)')
  })

  it.each([
    {
      text: 'a marker',
      html: '<p><a href="https://x.test/a">x.test/a</a>*</p>',
      markdown: '[x.test/a](https://x.test/a)\\*'
    },
    {
      text: 'an underscore',
      html: '<p><a href="https://x.test/a">x.test/a</a>_b</p>',
      markdown: '[x.test/a](https://x.test/a)\\_b'
    },
    {
      text: 'a letter',
      html: '<p><a href="https://x.test/a">x.test/a</a>foo</p>',
      markdown: '[x.test/a](https://x.test/a)foo'
    },
    {
      text: 'a full stop inside a word',
      html: '<p><a href="https://x.test/a">x.test/a</a>.b</p>',
      markdown: '[x.test/a](https://x.test/a).b'
    },
    {
      text: 'a hashtag',
      html: `<p><a href="https://x.test/a">x.test/a</a><a href="https://${HOST}/tags/t" class="hashtag" rel="tag">#<span>t</span></a></p>`,
      markdown: '[x.test/a](https://x.test/a)#t'
    },
    {
      text: 'the end of a bold span',
      html: '<p><strong>see <a href="https://x.test/a">x.test/a</a></strong></p>',
      markdown: '**see [x.test/a](https://x.test/a)**'
    },
    {
      text: 'a full stop and a space',
      html: '<p><a href="https://x.test/a">x.test/a</a>. Next</p>',
      markdown: 'https://x.test/a. Next'
    },
    {
      text: 'a closing parenthesis at the end',
      html: '<p>(<a href="https://x.test/a">x.test/a</a>)</p>',
      markdown: '(https://x.test/a)'
    },
    {
      text: 'a space',
      html: '<p><a href="https://x.test/a">x.test/a</a> and</p>',
      markdown: 'https://x.test/a and'
    },
    {
      text: 'a line break',
      html: '<p><a href="https://x.test/a">x.test/a</a><br>next</p>',
      markdown: 'https://x.test/a\nnext'
    }
  ])('ends a bare URL followed by $text', ({ html, markdown }) => {
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe(markdown)
    expect(renderMarkdown(result)).toBe(
      html.replace(
        /<a href="(https:[^"]+)">/g,
        '<a href="$1" target="_blank" rel="noopener noreferrer">'
      )
    )
  })

  it('ends an image URL before the text after it', () => {
    const result = storedHtmlToMarkdown(
      '<p>pic <img src="https://x.test/p.png">foo</p>'
    )
    expect(result).toBe('pic [https://x.test/p.png](https://x.test/p.png)foo')
    expect(renderMarkdown(result)).toContain('href="https://x.test/p.png"')
  })

  it.each([
    {
      construct: 'two emphasis spans',
      html: '<p><em>a</em><em>b</em></p>',
      markdown: '<em>a</em>*b*'
    },
    {
      construct: 'two bold spans',
      html: '<p><strong>a</strong><strong>b</strong></p>',
      markdown: '<strong>a</strong>**b**'
    },
    {
      construct: 'two strike spans',
      html: '<p><del>a</del><del>b</del></p>',
      markdown: '<del>a</del>~~b~~'
    },
    {
      construct: 'emphasis inside bold',
      html: '<p><strong><em>a</em></strong></p>',
      markdown: '**<em>a</em>**'
    },
    {
      construct: 'emphasis ending a bold span',
      html: '<p><strong>x <em>a</em></strong></p>',
      markdown: '**x <em>a</em>**'
    },
    {
      construct: 'emphasis after an escaped star',
      html: '<p>a*<em>b</em></p>',
      markdown: 'a\\*<em>b</em>'
    },
    {
      construct: 'bold beside strike',
      html: '<p><strong>a</strong><del>b</del></p>',
      markdown: '**a**~~b~~'
    }
  ])('keeps $construct apart', ({ html, markdown }) => {
    const result = storedHtmlToMarkdown(html)
    expect(result).toBe(markdown)
    expect(renderMarkdown(result)).toBe(html)
  })

  it('converts a large post in linear time', () => {
    const html = `<p>${'a b <br>'.repeat(25_000)}</p>`
    expect(html.length).toBeLessThan(MAX_MARKDOWN_HTML_LENGTH)
    const started = performance.now()
    const result = storedHtmlToMarkdown(html)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(result.split('\n')).toHaveLength(25_000)
  })

  it('falls back to escaped plain text past the size limit, quickly', () => {
    const html = `<p><strong>bold</strong> *star*<br>${'a b <br>'.repeat(40_000)}</p>`
    expect(html.length).toBeGreaterThan(MAX_MARKDOWN_HTML_LENGTH)
    const started = performance.now()
    const result = storedHtmlToMarkdown(html)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(result.startsWith('bold \\*star\\*\na b\n')).toBe(true)
  })

  it('falls back to plain text past the nesting limit', () => {
    const html = `<p>${'<span>'.repeat(200)}deep *text*${'</span>'.repeat(200)}</p>`
    expect(storedHtmlToMarkdown(html)).toBe('deep \\*text\\*')
  })
})
