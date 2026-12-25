import {
  Marked,
  RendererObject,
  Tokenizer,
  TokenizerAndRendererExtension,
  TokenizerObject
} from 'marked'

import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { withWebScheme } from '@/lib/utils/webScheme'

export type MentionMatchGroup = { username: string; domain: string | null }

// Mastodon's account grammar, in parts, so the tokenizer, the global regex
// below and every other reader (getMentions, the reply and limit checks) agree
// on what a mention is.
//
// A username is letters, digits and underscore, with `.` and `-` allowed only
// inside (`alice.smith`, `alice-smith`), so a sentence's full stop is never
// part of one. A domain is a host name — dot-separated labels of letters,
// digits and inner hyphens — with the optional port this server's own handles
// carry (`localhost:3000`).
const MENTION_USERNAME = '[a-zA-Z0-9_](?:[a-zA-Z0-9_.-]*[a-zA-Z0-9_])?'
const HOST_LABEL = '[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?'
const MENTION_DOMAIN = `${HOST_LABEL}(?:\\.${HOST_LABEL})*(?::\\d{1,5})?`

// Scripts written without spaces, or with endings joined to a name: a letter of
// one beside a handle (`@bob@example.comさん`) is prose, not part of it.
const PROSE_LETTER = `[${[
  'Han',
  'Hiragana',
  'Katakana',
  'Hangul',
  'Thai',
  'Lao',
  'Khmer',
  'Myanmar'
]
  .map((script) => `\\p{Script=${script}}`)
  .join('')}]`

// A mention never starts right after one of these (Mastodon's rule, and `@`),
// so the `@` of an address (`me@example.com`), a link (`/@bob`) or a longer
// handle (`x@y@z`) starts nothing, while `.@bob` and `(@bob)` are mentions. An
// underscore alone is emphasis (`_@bob hello_`), not part of a word.
const NOT_BEFORE_MENTION = `(?!${PROSE_LETTER})[\\p{L}\\p{N}@=/]_*`

// A handle this grammar cannot read to its end (`@john.doe@münchen.de`) is no
// mention: a shorter reading would name, and notify, somebody else.
const HANDLE_GOES_ON = `(?:[._-]+|(?!${PROSE_LETTER}))[\\p{L}\\p{N}@]`

const MENTION_REGEX = new RegExp(
  `@(?<username>${MENTION_USERNAME})(?:@(?<domain>${MENTION_DOMAIN}))?(?!${HANDLE_GOES_ON})`,
  'u'
)
const MENTION_TOKENIZER_REGEX = new RegExp(`^${MENTION_REGEX.source}`, 'u')
export const MENTION_GLOBAL_REGEX = new RegExp(
  `(?<!${NOT_BEFORE_MENTION})${MENTION_REGEX.source}`,
  'gu'
)
// Marked reads text up to and including an `@`, so it must be told to stop
// before one. What it hands over starts at the `@`; the tokenizer checks the
// text before it.
const MENTION_START_REGEX = new RegExp(`(?<!${NOT_BEFORE_MENTION})@`, 'u')
const NOT_BEFORE_MENTION_REGEX = new RegExp(`${NOT_BEFORE_MENTION}$`, 'u')
export const HASHTAG_TOKENIZER_REGEX = /^#([a-zA-Z0-9_]*[a-zA-Z_][a-zA-Z0-9_]*)/

export const LINK_BODY_LIMIT = 30

const hashtag: (baseURL: string) => TokenizerAndRendererExtension = (
  baseURL
) => ({
  name: 'hashtag',
  level: 'inline',
  start(src) {
    const match = src.match(/(^|\s+)#[a-zA-Z0-9_]/)
    if (!match) return
    return (match.index ?? 0) + match[1].length
  },
  tokenizer(src) {
    const match = HASHTAG_TOKENIZER_REGEX.exec(src)
    if (match) {
      return {
        type: 'hashtag',
        raw: match[0],
        tag: match[1]
      }
    }
  },
  renderer(token) {
    const tagLower = token.tag.toLowerCase()
    return `<a href="${baseURL}/tags/${tagLower}" class="hashtag" rel="tag">#<span>${token.tag}</span></a>`
  }
})

const mention: (baseURL: string) => TokenizerAndRendererExtension = (
  baseURL
) => ({
  name: 'mention',
  level: 'inline',
  start(src) {
    return MENTION_START_REGEX.exec(src)?.index
  },
  tokenizer(src, tokens) {
    const match = MENTION_TOKENIZER_REGEX.exec(src)
    if (!match) return
    if (NOT_BEFORE_MENTION_REGEX.test(tokens.at(-1)?.raw ?? '')) return

    const { username, domain } = match.groups as MentionMatchGroup
    return {
      type: 'mention',
      raw: match[0],
      username,
      domain
    }
  },
  renderer(token) {
    return `<span class="h-card"><a href="${baseURL}/${token.raw}" target="_blank" class="u-url mention">@<span>${token.username}</span></a></span>`
  }
})

const SHARED_RENDERER: RendererObject = {
  link({ href, title, text }) {
    if (title) {
      return `<a href="${href}" title="${title}" target="_blank" rel="noopener noreferrer">${text}</a>`
    }
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`
  }
}

const SHARED_TOKENIZER: TokenizerObject = {
  url(src) {
    const tokenizer = this as Tokenizer
    const cap = tokenizer.rules.inline.url.exec(src)
    if (!cap) return false
    if (cap[2] === '@') return false

    // do extended autolink path validation
    let prevCapZero
    do {
      prevCapZero = cap[0]
      cap[0] = tokenizer.rules.inline._backpedal.exec(cap[0])?.[0] ?? ''
    } while (prevCapZero !== cap[0])
    const href = cap[1] === 'www.' ? 'http://' + cap[0] : cap[0]
    try {
      const link = new URL(href)
      const hostname = link.host.startsWith('www.')
        ? link.host.slice(4)
        : link.host
      const pathnameWithSearch = `${link.pathname}${link.search}`
      const fullText = `${hostname}${pathnameWithSearch === '/' ? '' : pathnameWithSearch}`
      const text =
        fullText.length > LINK_BODY_LIMIT
          ? `${fullText.slice(0, LINK_BODY_LIMIT)}…`
          : fullText
      return {
        type: 'link',
        raw: cap[0],
        text,
        href,
        tokens: [
          {
            type: 'text',
            raw: cap[0],
            text
          }
        ]
      }
    } catch {
      return false
    }
  }
}

// The one Marked configuration used to render local status text. Both links
// are absolute on the author's own domain: a root-relative `/tags/x` is dead on
// another server, and the ActivityPub tag href stored beside the text is
// absolute too.
const createStatusMarked = (host: string) => {
  const baseURL = escapeHtml(withWebScheme(host))
  return new Marked({
    gfm: true,
    breaks: true,
    async: false,
    extensions: [mention(baseURL), hashtag(baseURL)],
    renderer: SHARED_RENDERER,
    tokenizer: SHARED_TOKENIZER
  })
}

export const convertMarkdownText = (host: string) => (text: string) =>
  (createStatusMarked(host).parse(text) as string).trim()
