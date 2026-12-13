import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'

import {
  getEditableText,
  looksLikeStoredHtml,
  pollHtmlToBlueskyPlainText
} from './storedHtmlToPlainText'

const renderMarkdown = convertMarkdownText('llun.test')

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

  it('turns a note stored as HTML into plain text', () => {
    expect(
      getEditableText({
        type: 'Note',
        text: '<p>First line<br />second &amp; more</p><p>Next paragraph</p>'
      })
    ).toBe('First line\nsecond & more\n\nNext paragraph')
  })

  it('turns a poll into plain text', () => {
    expect(
      getEditableText({
        type: 'Poll',
        text: renderMarkdown('Which **one**?\n\n- tea\n- coffee')
      })
    ).toBe('Which one?\n\ntea\ncoffee')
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

describe('pollHtmlToBlueskyPlainText (the Bluesky copy)', () => {
  it('keeps the visible text of a remote mention link', () => {
    expect(pollHtmlToBlueskyPlainText(MASTODON_MENTION_HTML)).toBe(
      'Hi @bob there'
    )
  })
})
