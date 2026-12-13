import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'

import {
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

  it('falls back to plain text past the nesting limit', () => {
    const html = `<p>${'<span>'.repeat(200)}deep *text*${'</span>'.repeat(200)}</p>`
    expect(storedHtmlToMarkdown(html)).toBe('deep \\*text\\*')
  })
})
