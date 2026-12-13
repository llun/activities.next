import { htmlToDOM } from 'html-react-parser'
import type { Element as HtmlElement } from 'html-react-parser'

import {
  type HtmlDomNode,
  hasClass,
  isAbsoluteHttpUrl,
  isBlueskyProfileOrHashtagUrl,
  isDisplayTextForHref,
  isHtmlElement,
  isHtmlText,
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

// Characters Markdown reads anywhere in a line. `_` only matters at a word
// edge (GFM never emphasises inside a word), `<` only before a tag and `&`
// only before an entity, so `snake_case`, `1 < 2` and `R&D` stay readable.
const escapeInline = (text: string): string =>
  text
    .replace(/[\\`*[\]~]/g, '\\$&')
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '\\_')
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

class InlineWriter {
  out = ''

  // `startsLine`: whether this writer's first text begins a line, where
  // leading spaces go and line-start markers are escaped. A nested writer
  // (a bold span's content) inherits it from where it is written.
  constructor(
    private readonly context: MarkdownContext,
    private readonly startsLine = true
  ) {}

  private get atLineStart() {
    return this.out === '' ? this.startsLine : this.out.endsWith('\n')
  }

  text(raw: string) {
    let text = raw.replace(/\s+/g, ' ')
    if (this.atLineStart) text = text.replace(/^ +/, '')
    if (this.out.endsWith(' ') && text.startsWith(' ')) text = text.slice(1)
    if (!text) return
    const escaped = escapeInline(text)
    this.out += this.atLineStart ? escapeLineStart(escaped) : escaped
  }

  raw(markdown: string) {
    if (this.out.endsWith(' ') && markdown.startsWith(' ')) {
      markdown = markdown.slice(1)
    }
    this.out += markdown
  }

  lineBreak() {
    this.out = `${this.out.replace(/[ \t]+$/, '')}\n`
  }

  // Wrap a span in `**`/`*`/`~~`, keeping its edge spaces outside the
  // markers, where Markdown needs them.
  private wrapped(marker: string, nodes: HtmlDomNode[]) {
    const content = this.nested(nodes)
    const core = content.trim()
    if (!core) {
      if (content) this.text(' ')
      return
    }
    if (/^\s/.test(content)) this.text(' ')
    this.raw(`${marker}${core}${marker}`)
    if (/\s$/.test(content)) this.text(' ')
  }

  private nested(nodes: HtmlDomNode[]): string {
    const writer = new InlineWriter(
      { ...this.context, depth: this.context.depth + 1 },
      this.atLineStart
    )
    writer.nodes(nodes)
    return writer.out
  }

  private code(node: HtmlElement) {
    const content = rawTextOf(node.children).replace(/\n/g, ' ')
    if (!content) return
    const fence = backtickFence(content, 1)
    const pad = /^`|`$/.test(content) ? ' ' : ''
    this.raw(`${fence}${pad}${content}${pad}${fence}`)
  }

  private url(href: string) {
    if (/[A-Za-z0-9]$/.test(this.out)) this.out += ' '
    this.raw(href)
  }

  private anchor(node: HtmlElement) {
    const href = node.attribs?.href?.trim() ?? ''
    const visible = rawTextOf(node.children).replace(/\s+/g, ' ').trim()

    if (hasClass(node, 'mention')) {
      const handle =
        mentionFromHref(href) ?? this.context.qualifyMention(href) ?? null
      if (handle) this.raw(handle)
      else this.text(visible)
      return
    }
    // A hashtag or a Bluesky profile/hashtag link is its visible `#tag` or
    // `@handle`, which Markdown links again when it is saved.
    if (
      hasClass(node, 'hashtag') ||
      ((visible.startsWith('@') || visible.startsWith('#')) &&
        isBlueskyProfileOrHashtagUrl(href))
    ) {
      this.raw(visible)
      return
    }
    if (!href || !isAbsoluteHttpUrl(href)) {
      this.nodes(node.children)
      return
    }
    if (!visible || isDisplayTextForHref(visible, href)) {
      this.url(href)
      return
    }
    const label = this.nested(node.children)
    if (/^\s/.test(label)) this.text(' ')
    this.raw(`[${label.trim()}](${linkDestination(href)})`)
    if (/\s$/.test(label)) this.text(' ')
  }

  nodes(nodes: HtmlDomNode[]) {
    if (this.context.depth >= MAX_MARKDOWN_HTML_DEPTH) {
      walkPollHtmlNodes(nodes)
        .split('\n')
        .forEach((line, index) => {
          if (index > 0) this.lineBreak()
          this.text(line)
        })
      return
    }
    for (const node of nodes) {
      if (isHtmlText(node)) {
        this.text(node.data)
        continue
      }
      if (!isHtmlElement(node)) continue
      const tag = node.name.toLowerCase()
      if (tag === 'br') this.lineBreak()
      else if (STRONG_TAGS.has(tag)) this.wrapped('**', node.children)
      else if (EMPHASIS_TAGS.has(tag)) this.wrapped('*', node.children)
      else if (STRIKE_TAGS.has(tag)) this.wrapped('~~', node.children)
      else if (tag === 'code') this.code(node)
      else if (tag === 'a') this.anchor(node)
      else if (tag === 'input') {
        // A GFM task list item's checkbox.
        if (node.attribs?.type === 'checkbox') {
          this.raw('checked' in (node.attribs ?? {}) ? '[x] ' : '[ ] ')
        }
      } else if (tag === 'img') {
        const alt = (node.attribs?.alt ?? '').trim()
        const src = (node.attribs?.src ?? '').trim()
        const hasHttpSrc = isAbsoluteHttpUrl(src)
        if (alt && !(hasHttpSrc && alt === src)) this.text(alt)
        if (hasHttpSrc) this.url(src)
      } else {
        // A transparent element (`span`, `u`, …): its children continue the
        // same line, one level deeper.
        const writer = new InlineWriter(
          { ...this.context, depth: this.context.depth + 1 },
          this.startsLine
        )
        writer.out = this.out
        writer.nodes(node.children)
        this.out = writer.out
      }
    }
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
    depth: 0,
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
// elements (`<p>…</p>`) and breaks lines only between tags (`</p>\n<p>`, a
// `<pre>` aside). Markdown that merely starts with a tag (`<br>\n- item`)
// breaks lines inside its text and stays Markdown.
const STORED_HTML_BLOCK = '(?:p|div|blockquote|ul|ol|pre|h[1-6])'
const STORED_HTML_OPEN_PATTERN = new RegExp(`^<${STORED_HTML_BLOCK}[\\s>]`, 'i')
const STORED_HTML_CLOSE_PATTERN = new RegExp(
  `</${STORED_HTML_BLOCK}\\s*>$`,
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
