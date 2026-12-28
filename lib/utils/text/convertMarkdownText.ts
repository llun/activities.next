import {
  Marked,
  RendererObject,
  Tokenizer,
  TokenizerAndRendererExtension,
  TokenizerObject
} from 'marked'

import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import {
  HASHTAG_START_REGEX,
  getHashtagUrl,
  readHashtagName
} from '@/lib/utils/text/mastodonHashtag'
import {
  MENTION_DOMAIN,
  MENTION_USERNAME,
  NOT_BEFORE_MENTION,
  PROSE_LETTER
} from '@/lib/utils/text/mentionGrammar'
import { withWebScheme } from '@/lib/utils/webScheme'

export type MentionMatchGroup = { username: string; domain: string | null }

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
// A hashtag starts a run of text or follows whitespace, `>` or a link. Mastodon
// also allows other characters before it, such as `(` or an emoji.
const BEFORE_HASHTAG_REGEX = /[\s>]$/

export const LINK_BODY_LIMIT = 30

const hashtag = (
  baseURL: string,
  onHashtag?: (name: string) => void
): TokenizerAndRendererExtension => ({
  name: 'hashtag',
  level: 'inline',
  start(src) {
    return HASHTAG_START_REGEX.exec(src)?.index
  },
  tokenizer(src, tokens) {
    const before = tokens.at(-1)
    if (
      before &&
      before.type !== 'link' &&
      !BEFORE_HASHTAG_REGEX.test(before.raw)
    ) {
      return
    }
    const tag = readHashtagName(src)
    return tag ? { type: 'hashtag', raw: `#${tag}`, tag } : undefined
  },
  renderer(token) {
    onHashtag?.(token.tag)
    return `<a href="${getHashtagUrl(baseURL, token.tag)}" class="hashtag" rel="tag">#<span>${token.tag}</span></a>`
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
const createStatusMarked = (
  host: string,
  onHashtag?: (name: string) => void
) => {
  const baseURL = escapeHtml(withWebScheme(host))
  return new Marked({
    gfm: true,
    breaks: true,
    async: false,
    extensions: [mention(baseURL), hashtag(baseURL, onHashtag)],
    renderer: SHARED_RENDERER,
    tokenizer: SHARED_TOKENIZER
  })
}

export const convertMarkdownText = (host: string) => (text: string) =>
  (createStatusMarked(host).parse(text) as string).trim()

/**
 * The hashtags of a local post as typed, in order. They are the ones its
 * rendered text links, because rendering is what finds them.
 */
export const readHashtags = (text: string): string[] => {
  const names: string[] = []
  createStatusMarked('', (name) => names.push(name)).parse(text)
  return names
}
