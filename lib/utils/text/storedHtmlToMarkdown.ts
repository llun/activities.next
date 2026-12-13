import { htmlToDOM } from 'html-react-parser'
import type { Element as HtmlElement } from 'html-react-parser'

import {
  type HtmlDomNode,
  TextBuffer,
  hasClass,
  isAbsoluteHttpUrl,
  isBlueskyProfileOrHashtagUrl,
  isDisplayTextForHref,
  isHtmlElement,
  isHtmlText,
  lastCharOf,
  mentionFromHref,
  walkPollHtmlNodes
} from './storedHtmlToPlainText'

// The edit path: stored post HTML (a poll's rendered text, an imported or
// older post) back to the Markdown its author would have typed, so an edit
// keeps bold, lists, quotes, code and links when it is saved (and rendered)
// again. The Bluesky copy stays plain text (`storedHtmlToPlainText.ts`). No
// server-only imports: the composer uses it.

type MentionTag = { type: string; name: string; value: string }

type MarkdownContext = {
  depth: number
  qualifyMention: (href: string) => string | null
}

// Bound recursion so deeply nested HTML cannot overflow the call stack; past
// it a subtree falls back to the plain-text walker, which is iterative there.
const MAX_MARKDOWN_HTML_DEPTH = 64

// Past this much HTML the whole post goes through the plain-text walker
// (its text escaped, its formatting dropped), bounding the work on any post.
// A local post's rendered HTML stays well under it.
export const MAX_MARKDOWN_HTML_LENGTH = 256 * 1024

const BLOCK_TAGS = new Set([
  'article',
  'blockquote',
  'div',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul'
])

const STRONG_TAGS = new Set(['strong', 'b'])
const EMPHASIS_TAGS = new Set(['em', 'i'])
const STRIKE_TAGS = new Set(['del', 's', 'strike'])

// A custom emoji's `:shortcode:` as the save path finds it in the Markdown
// (`EMOJI_SHORTCODE_REGEX` in `getEmojiTags.ts`), which an escape would hide.
const EMOJI_SHORTCODE_PATTERN = /^:[A-Za-z0-9_]{2,}:$/
// A neighbour that would join a shortcode to the word or token beside it.
const JOINS_SHORTCODE = /^[A-Za-z0-9:]$/

// Characters Markdown reads anywhere in a line. `_` only matters at a word
// edge (GFM never emphasises inside a word) and stays as typed in a
// `:shortcode:`, `<` only before a tag and `&` only before an entity, so
// `snake_case`, `:_blob:`, `1 < 2` and `R&D` stay readable.
// Two shortcodes with edge underscores in one paragraph (`:_a: :b_:`) can
// still pair as emphasis, exactly as they do when typed; escaping them would
// hide the emoji from the save path instead.
const escapeInline = (text: string): string =>
  text
    .replace(/[\\`*[\]~]/g, '\\$&')
    .replace(
      /(?<![A-Za-z0-9:]):[A-Za-z0-9_]{2,}:(?![A-Za-z0-9:])|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g,
      (match) => (match === '_' ? '\\_' : match)
    )
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/&(?=#?[A-Za-z0-9]+;)/g, '\\&')

// Characters Markdown reads only at the start of a line: a heading, quote,
// table row, list item, or a setext underline / thematic break.
const escapeLineStart = (text: string): string => {
  if (/^[#>|]/.test(text)) return `\\${text}`
  if (/^[-+](?=\s|$)/.test(text) || /^(-+|=+)\s*$/.test(text)) {
    return `\\${text}`
  }
  return text.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
}

// The text of a subtree as written, for code: entities decoded, `<br>` as a
// line break. Iterative, so nesting depth does not matter.
const rawTextOf = (nodes: HtmlDomNode[]): string => {
  let out = ''
  const stack = [...nodes].reverse()
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (isHtmlText(node)) {
      out += node.data
      continue
    }
    if (!isHtmlElement(node)) continue
    if (node.name.toLowerCase() === 'br') {
      out += '\n'
      continue
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      stack.push(node.children[index])
    }
  }
  return out
}

const backtickFence = (text: string, minimum: number): string => {
  const longest = Math.max(
    0,
    ...Array.from(text.matchAll(/`+/g), (match) => match[0].length)
  )
  return '`'.repeat(Math.max(minimum, longest + 1))
}

// A link destination Markdown reads whole: `<…>` when it holds spaces or
// parentheses, which a bare destination would end at.
const linkDestination = (href: string): string =>
  /[\s()]/.test(href)
    ? `<${href.replace(/</g, '%3C').replace(/>/g, '%3E')}>`
    : href

// A link's label as its visible text. The renderer (`SHARED_RENDERER.link` in
// `convertMarkdownText.ts`) writes a label's source into the HTML as is, only
// unescaping `\[` and `\]`, so a Markdown escape or marker there would show.
// Brackets, backslashes and the `<`/`&` HTML would read as a tag or entity are
// written as entities, which the renderer passes through as the same visible
// text (and which no Markdown escape can undo).
const escapeLinkLabel = (label: string): string =>
  label
    .replace(/&(?=#?[A-Za-z0-9]+;)/g, '&amp;')
    .replace(/\\/g, '&#92;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
    .replace(/<(?=[A-Za-z/!?])/g, '&lt;')

type Wrapper = { marker: string; tag: string }
const STRONG: Wrapper = { marker: '**', tag: 'strong' }
const EMPHASIS: Wrapper = { marker: '*', tag: 'em' }
const STRIKE: Wrapper = { marker: '~~', tag: 'del' }

// '' is a line's start or end, which Markdown reads as whitespace.
const isSpace = (char: string) => char === '' || /^\s$/u.test(char)
const isPunctuation = (char: string) => /^[\p{P}\p{S}]$/u.test(char)

const firstChar = (text: string): string => {
  const code = text.codePointAt(0)
  return code === undefined ? '' : String.fromCodePoint(code)
}

/**
 * Whether `**core**` (or `*`/`~~`) between `before` and `after` reads as
 * markup: CommonMark's flanking rules want a run before punctuation to follow
 * whitespace or punctuation, and one after punctuation to precede them, so
 * `<strong>foo.</strong>bar` cannot be `**foo.**bar`. A marker character
 * beside the run would join it into a longer one (`*a**b*`).
 */
const markersFlank = (
  marker: string,
  before: string,
  core: string,
  after: string
): boolean => {
  if (before === marker[0] || after === marker[0]) return false
  const first = firstChar(core)
  const last = lastCharOf(core)
  const opens =
    !isPunctuation(first) || isSpace(before) || isPunctuation(before)
  const closes = !isPunctuation(last) || isSpace(after) || isPunctuation(after)
  return opens && closes
}

/**
 * The first two characters written after the current node ('' past the line's
 * end), as flanking and a bare URL's end read them.
 */
type Following = () => string

// A stand-in for what a link, mention, hashtag, code span or task box starts
// with: punctuation, which is neither a marker nor a bare URL's end.
const PUNCTUATION_STAND_IN = '['

// What marked's GFM autolink drops from a bare URL's end when whitespace (or
// the line's end) comes next. Anything else would join the URL.
const AUTOLINK_TRAILING_PATTERN = /^[.,:;!?"')]$/

// Whether a bare URL followed by `next` is read back as just `href`.
const endsBareUrl = (href: string, next: string): boolean => {
  // marked trims trailing punctuation (and an unbalanced `)`) off an
  // autolink, so an href that ends in one would lose it.
  if (/[?!.,:;*_'"~)]$/.test(href)) return false
  const [first = '', second = ''] = Array.from(next.slice(0, 4))
  if (isSpace(first)) return true
  // `(…)` and `&…;` in the URL change what marked trims at its end.
  if (/[(&]/.test(href)) return false
  return AUTOLINK_TRAILING_PATTERN.test(first) && isSpace(second)
}

const charsAfter = (
  nodes: HtmlDomNode[],
  index: number,
  after: Following
): string => {
  // Iterative, and stops once two characters (or a marker, link, …) are known.
  let out = ''
  const stack: { list: HtmlDomNode[]; next: number }[] = [
    { list: nodes, next: index + 1 }
  ]
  const take = (text: string): boolean => {
    for (const char of text) {
      out += char
      if (out.length >= 2) return true
    }
    return false
  }
  while (stack.length > 0) {
    const top = stack[stack.length - 1]
    if (top.next >= top.list.length) {
      stack.pop()
      continue
    }
    const node = top.list[top.next]
    top.next += 1
    if (isHtmlText(node)) {
      if (take(node.data)) return out
      continue
    }
    if (!isHtmlElement(node)) continue
    const tag = node.name.toLowerCase()
    if (tag === 'br') return `${out}\n`
    if (tag === 'img') {
      const alt = (node.attribs?.alt ?? '').trim()
      if (alt) {
        if (take(alt)) return out
        continue
      }
      if (isAbsoluteHttpUrl((node.attribs?.src ?? '').trim())) {
        return `${out} `
      }
      continue
    }
    if (STRONG_TAGS.has(tag) || EMPHASIS_TAGS.has(tag)) return `${out}*`
    if (STRIKE_TAGS.has(tag)) return `${out}~`
    if (
      tag === 'code' ||
      (tag === 'input' && node.attribs?.type === 'checkbox') ||
      (tag === 'a' &&
        (hasClass(node, 'mention') ||
          hasClass(node, 'hashtag') ||
          isAbsoluteHttpUrl(node.attribs?.href?.trim() ?? '')))
    ) {
      return `${out}${PUNCTUATION_STAND_IN}`
    }
    stack.push({ list: node.children, next: 0 })
  }
  return `${out}${after()}`
}

const END_OF_LINE: Following = () => ''

class InlineWriter {
  // `startsLine`: whether this writer's first text begins a line, where
  // leading spaces go and line-start markers are escaped. A nested writer
  // (a bold span's content) inherits it from where it is written. `before`:
  // the character written just before this writer's first text ('' at a
  // line start). `out` is shared with a transparent element's writer.
  constructor(
    private readonly context: MarkdownContext,
    private readonly startsLine = true,
    readonly out = new TextBuffer(),
    private readonly before = ''
  ) {}

  private get atLineStart() {
    return this.out.length === 0 ? this.startsLine : this.out.lastChar === '\n'
  }

  private get charBefore() {
    return this.out.length === 0 ? this.before : this.out.lastChar
  }

  text(raw: string) {
    let text = raw.replace(/\s+/g, ' ')
    if (this.atLineStart) text = text.replace(/^ +/, '')
    if (this.out.lastChar === ' ' && text.startsWith(' ')) text = text.slice(1)
    if (!text) return
    const escaped = escapeInline(text)
    this.out.append(this.atLineStart ? escapeLineStart(escaped) : escaped)
  }

  raw(markdown: string) {
    if (this.out.lastChar === ' ' && markdown.startsWith(' ')) {
      markdown = markdown.slice(1)
    }
    this.out.append(markdown)
  }

  lineBreak() {
    this.out.trimEnd(' \t')
    this.out.append('\n')
  }

  // Wrap a span in `**`/`*`/`~~`, keeping its edge spaces outside the
  // markers, where Markdown needs them; where the markers would not flank
  // (next to punctuation), the span keeps its HTML tag, which the renderer
  // and the sanitizer pass through.
  private wrapped(
    { marker, tag }: Wrapper,
    nodes: HtmlDomNode[],
    after: Following
  ) {
    const content = this.nested(nodes, marker[0])
    const core = content.trim()
    if (!core) {
      if (content) this.text(' ')
      return
    }
    if (/^\s/.test(content)) this.text(' ')
    const trailingSpace = /\s$/.test(content)
    this.raw(
      markersFlank(
        marker,
        this.charBefore,
        core,
        trailingSpace ? ' ' : firstChar(after())
      )
        ? `${marker}${core}${marker}`
        : `<${tag}>${core}</${tag}>`
    )
    if (trailingSpace) this.text(' ')
  }

  // A span's content, written between its `marker` characters.
  private nested(nodes: HtmlDomNode[], marker: string): string {
    const writer = new InlineWriter(
      { ...this.context, depth: this.context.depth + 1 },
      this.atLineStart,
      new TextBuffer(),
      marker
    )
    writer.nodes(nodes, () => marker)
    return writer.out.toString()
  }

  private code(node: HtmlElement) {
    const content = rawTextOf(node.children).replace(/\n/g, ' ')
    if (!content) return
    const fence = backtickFence(content, 1)
    const pad = /^`|`$/.test(content) ? ' ' : ''
    this.raw(`${fence}${pad}${content}${pad}${fence}`)
  }

  // A bare URL, set apart from text before it so it is read as a link. When
  // what follows would join the URL (a letter, an escape, `.b`), it is
  // written as `[label](href)`, which renders the same link and stops there.
  private url(href: string, label: string, after: Following) {
    if (this.out.length > 0 && !/[\s(]/.test(this.out.lastChar)) {
      this.out.append(' ')
    }
    this.raw(
      endsBareUrl(href, after())
        ? href
        : `[${escapeLinkLabel(label || href)}](${linkDestination(href)})`
    )
  }

  // A custom emoji's `:shortcode:` as written, set apart from a word or
  // token beside it, so saving it finds the emoji again.
  private emoji(alt: string, after: Following) {
    if (!EMOJI_SHORTCODE_PATTERN.test(alt)) {
      this.text(alt)
      return
    }
    if (JOINS_SHORTCODE.test(this.charBefore)) this.raw(' ')
    this.raw(alt)
    if (JOINS_SHORTCODE.test(firstChar(after()))) this.raw(' ')
  }

  private anchor(node: HtmlElement, after: Following) {
    const href = node.attribs?.href?.trim() ?? ''
    const spaced = rawTextOf(node.children).replace(/\s+/g, ' ')
    const visible = spaced.trim()

    // A hashtag (Mastodon's is `class="mention hashtag"`) or a Bluesky
    // profile/hashtag link is its visible `#tag` or `@handle`, which Markdown
    // links again when it is saved.
    if (
      hasClass(node, 'hashtag') ||
      ((visible.startsWith('@') || visible.startsWith('#')) &&
        isBlueskyProfileOrHashtagUrl(href))
    ) {
      this.raw(visible)
      return
    }
    if (hasClass(node, 'mention')) {
      const handle =
        mentionFromHref(href) ?? this.context.qualifyMention(href) ?? null
      if (handle) this.raw(handle)
      else this.text(visible)
      return
    }
    if (!href || !isAbsoluteHttpUrl(href)) {
      this.nodes(node.children)
      return
    }
    if (!visible || isDisplayTextForHref(visible, href)) {
      this.url(href, visible, after)
      return
    }
    // The label is plain visible text: the renderer shows a label's source
    // as written, so bold or code inside it would show its markers.
    if (spaced.startsWith(' ')) this.text(' ')
    this.raw(`[${escapeLinkLabel(visible)}](${linkDestination(href)})`)
    if (spaced.endsWith(' ')) this.text(' ')
  }

  nodes(nodes: HtmlDomNode[], after: Following = END_OF_LINE) {
    if (this.context.depth >= MAX_MARKDOWN_HTML_DEPTH) {
      walkPollHtmlNodes(nodes)
        .split('\n')
        .forEach((line, index) => {
          if (index > 0) this.lineBreak()
          this.text(line)
        })
      return
    }
    nodes.forEach((node, index) => {
      const following = () => charsAfter(nodes, index, after)
      if (isHtmlText(node)) {
        this.text(node.data)
        return
      }
      if (!isHtmlElement(node)) return
      const tag = node.name.toLowerCase()
      if (tag === 'br') this.lineBreak()
      else if (STRONG_TAGS.has(tag))
        this.wrapped(STRONG, node.children, following)
      else if (EMPHASIS_TAGS.has(tag))
        this.wrapped(EMPHASIS, node.children, following)
      else if (STRIKE_TAGS.has(tag))
        this.wrapped(STRIKE, node.children, following)
      else if (tag === 'code') this.code(node)
      else if (tag === 'a') this.anchor(node, following)
      else if (tag === 'input') {
        // A GFM task list item's checkbox.
        if (node.attribs?.type === 'checkbox') {
          this.raw('checked' in (node.attribs ?? {}) ? '[x] ' : '[ ] ')
        }
      } else if (tag === 'img') {
        const alt = (node.attribs?.alt ?? '').trim()
        // A custom emoji is its `:shortcode:`, which is saved as the emoji.
        if (hasClass(node, 'emoji')) {
          if (alt) this.emoji(alt, following)
          return
        }
        const src = (node.attribs?.src ?? '').trim()
        const hasHttpSrc = isAbsoluteHttpUrl(src)
        if (alt && !(hasHttpSrc && alt === src)) this.text(alt)
        if (hasHttpSrc) this.url(src, '', following)
      } else {
        // A transparent element (`span`, `u`, …): its children continue the
        // same line, one level deeper.
        new InlineWriter(
          { ...this.context, depth: this.context.depth + 1 },
          this.startsLine,
          this.out,
          this.before
        ).nodes(node.children, following)
      }
    })
  }
}

// A paragraph's inline Markdown, each line trimmed.
const inlineMarkdown = (
  nodes: HtmlDomNode[],
  context: MarkdownContext
): string => {
  const writer = new InlineWriter(context)
  writer.nodes(nodes)
  return writer.out
    .toString()
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
}

const prefixLines = (text: string, first: string, rest: string): string =>
  text
    .split('\n')
    .map((line, index) =>
      index === 0 ? `${first}${line}` : line ? `${rest}${line}` : ''
    )
    .join('\n')

const listMarkdown = (node: HtmlElement, context: MarkdownContext): string => {
  const ordered = node.name.toLowerCase() === 'ol'
  const start = Number.parseInt(node.attribs?.start ?? '', 10)
  let number = Number.isFinite(start) ? start : 1
  const items = node.children.filter(
    (child): child is HtmlElement =>
      isHtmlElement(child) && child.name.toLowerCase() === 'li'
  )
  // A loose list wraps its items in paragraphs and keeps blank lines between.
  const loose = items.some((item) =>
    item.children.some(
      (child) => isHtmlElement(child) && child.name.toLowerCase() === 'p'
    )
  )
  return items
    .map((item) => {
      const marker = ordered ? `${number++}. ` : '- '
      const body = blocksMarkdown(item.children, context, !loose)
      if (!body) return marker.trimEnd()
      return prefixLines(body, marker, ' '.repeat(marker.length))
    })
    .join(loose ? '\n\n' : '\n')
}

const blockMarkdown = (node: HtmlElement, context: MarkdownContext): string => {
  const tag = node.name.toLowerCase()
  const inner = { ...context, depth: context.depth + 1 }
  if (tag === 'hr') return '---'
  if (tag === 'pre') {
    const code = node.children.find(
      (child): child is HtmlElement =>
        isHtmlElement(child) && child.name.toLowerCase() === 'code'
    )
    const language =
      /(?:^|\s)language-(\S+)/.exec(code?.attribs?.class ?? '')?.[1] ?? ''
    const content = rawTextOf(node.children).replace(/\n$/, '')
    const fence = backtickFence(content, 3)
    return `${fence}${language}\n${content}\n${fence}`
  }
  if (/^h[1-6]$/.test(tag)) {
    const text = inlineMarkdown(node.children, inner).replace(/\n/g, ' ')
    return text ? `${'#'.repeat(Number(tag[1]))} ${text}` : ''
  }
  if (tag === 'blockquote') {
    const body = blocksMarkdown(node.children, inner)
    return body
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n')
  }
  if (tag === 'ul' || tag === 'ol') return listMarkdown(node, inner)
  return blocksMarkdown(node.children, inner)
}

// Block children joined by blank lines (or single breaks inside a tight list
// item); a run of inline nodes between blocks is one paragraph.
const blocksMarkdown = (
  nodes: HtmlDomNode[],
  context: MarkdownContext,
  tight = false
): string => {
  if (context.depth >= MAX_MARKDOWN_HTML_DEPTH) {
    return inlineMarkdown(nodes, context)
  }
  const parts: string[] = []
  let run: HtmlDomNode[] = []
  const flush = () => {
    const text = run.length > 0 ? inlineMarkdown(run, context) : ''
    if (text) parts.push(text)
    run = []
  }
  for (const node of nodes) {
    if (isHtmlText(node)) {
      if (run.length > 0 || node.data.trim()) run.push(node)
      continue
    }
    if (!isHtmlElement(node)) continue
    if (!BLOCK_TAGS.has(node.name.toLowerCase())) {
      run.push(node)
      continue
    }
    flush()
    const block = blockMarkdown(node, context)
    if (block) parts.push(block)
  }
  flush()
  return parts.join(tight ? '\n' : '\n\n')
}

// `/@user` (Mastodon, Misskey) or `/users/user` (the actor id) on a server.
const PROFILE_PATH_PATTERN = /^\/(?:@|users\/)([^/\s@]+)\/?$/

const hostOf = (value: string): string | null => {
  try {
    return new URL(value).host.toLowerCase()
  } catch {
    return null
  }
}

/**
 * A mention link whose href is not this server's `/@user@host` form, as the
 * handle to edit. A link to this server (`https://<localHost>/@alice`) stays
 * `@alice`, as its author wrote it. A remote one
 * (`https://mastodon.social/@bob`) becomes `@bob@mastodon.social`, so an edit
 * keeps mentioning the same account; the status's own mention tag wins when it
 * names the same user on that server, since an account's handle domain can
 * differ from the host serving it.
 */
const qualifyMentionFromHref =
  (tags: MentionTag[], localHost?: string) =>
  (href: string): string | null => {
    let parsed: URL
    try {
      parsed = new URL(href)
    } catch {
      return null
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const match = PROFILE_PATH_PATTERN.exec(parsed.pathname)
    if (!match) return null
    const username = match[1]
    const host = parsed.host.toLowerCase()
    if (localHost && host === localHost.toLowerCase()) return `@${username}`
    const tag = tags.find((item) => {
      if (item.type !== 'mention') return false
      const [user, domain] = item.name.replace(/^@/, '').split('@')
      if (!user || !domain || user.toLowerCase() !== username.toLowerCase()) {
        return false
      }
      return item.value === href || hostOf(item.value) === host
    })
    return tag ? `@${tag.name.replace(/^@/, '')}` : `@${username}@${host}`
  }

export interface StoredHtmlToMarkdownOptions {
  /** The status's tags: a remote mention's handle comes from its mention tag. */
  tags?: MentionTag[] | null
  /** This server's host: a mention link to it stays `@user`. */
  localHost?: string
}

/**
 * Stored post HTML as Markdown that renders back to the same post:
 * `**bold**`, `*emphasis*`, `~~strike~~`, `- `/`1. ` lists, `> ` quotes,
 * fenced and inline code, `[label](url)` links (a bare URL when the label is
 * the URL), mentions and hashtags as `@user@host`/`#tag`. Text that Markdown
 * would read as markup is escaped, so a decoded `&lt;b&gt;` stays text.
 */
export const storedHtmlToMarkdown = (
  html: string,
  options: StoredHtmlToMarkdownOptions = {}
): string => {
  if (!html) return ''
  return blocksMarkdown(htmlToDOM(html), {
    depth: html.length > MAX_MARKDOWN_HTML_LENGTH ? MAX_MARKDOWN_HTML_DEPTH : 0,
    qualifyMention: qualifyMentionFromHref(
      options.tags ?? [],
      options.localHost
    )
  }).trim()
}

// A local note stores the Markdown its author typed; a poll stores rendered
// HTML (an older edit stored a poll's Markdown as typed), and so does a post
// that arrived as HTML (an import, an older post). Nothing in the status says
// which, so it is read from the text: stored HTML is wholly wrapped in block
// elements (`<p>…</p>`, a `<hr>` at either end) and breaks lines only between tags (`</p>\n<p>`, a
// `<pre>` aside). Markdown that merely starts with a tag (`<br>\n- item`)
// breaks lines inside its text and stays Markdown.
const STORED_HTML_BLOCK = '(?:p|div|blockquote|ul|ol|pre|table|h[1-6])'
const STORED_HTML_OPEN_PATTERN = new RegExp(
  `^<(?:${STORED_HTML_BLOCK}[\\s>]|hr[\\s/>])`,
  'i'
)
const STORED_HTML_CLOSE_PATTERN = new RegExp(
  `(?:</${STORED_HTML_BLOCK}\\s*|<hr(?:\\s[^<>]*)?/?)>$`,
  'i'
)
const PRE_BLOCK_PATTERN = /<pre[\s>][\s\S]*?<\/pre\s*>/gi
// A line break with text, not a tag, on either side of it.
const TEXT_LINE_BREAK_PATTERN = /[^>\s][ \t]*\r?\n|\n[ \t]*[^<\s]/

export const looksLikeStoredHtml = (text: string): boolean => {
  const trimmed = text.trim()
  if (
    !STORED_HTML_OPEN_PATTERN.test(trimmed) ||
    !STORED_HTML_CLOSE_PATTERN.test(trimmed)
  ) {
    return false
  }
  return !TEXT_LINE_BREAK_PATTERN.test(
    trimmed.replace(PRE_BLOCK_PATTERN, '<pre></pre>')
  )
}

/**
 * The text a person edits for a stored post: a note's (or poll's) Markdown as
 * stored, and stored HTML back as Markdown, never its markup.
 */
export const getEditableText = (
  status: {
    type: string
    text?: string | null
    tags?: MentionTag[] | null
  },
  options: { localHost?: string } = {}
): string => {
  const text = status.text ?? ''
  if (!looksLikeStoredHtml(text)) return text
  return storedHtmlToMarkdown(text, {
    tags: status.tags,
    localHost: options.localHost
  })
}
