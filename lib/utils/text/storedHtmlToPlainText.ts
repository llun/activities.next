import { htmlToDOM } from 'html-react-parser'
import type {
  DOMNode,
  Element as HtmlElement,
  Text as HtmlText
} from 'html-react-parser'

import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'

// Stored post HTML (a poll's rendered text, an imported or remote post, a
// Bluesky post) back to plain text with its paragraph and list breaks, full
// link and image URLs, full remote mention handles and decoded entities. Used
// for a post's Bluesky copy and Mastodon's `text`. The edit path turns stored
// HTML back into Markdown instead (`storedHtmlToMarkdown.ts`), reusing the
// helpers exported here. No server-only imports: client code uses it.

export type HtmlDomNode = DOMNode | HtmlElement['children'][number]

const POLL_BLOCK_TAGS = new Set([
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre'
])

// Bound recursion so deeply nested HTML cannot overflow the call stack. Each
// nested list level costs two element levels, so the limit sits well above the
// nesting a post can hold; the iterative fallback below takes over past it.
const MAX_POLL_HTML_DEPTH = 64

const MENTION_HREF_PATH_PATTERN = /^\/(@[^/\s@]+@[^/\s@]+)$/

// Next text starting with whitespace or closing/clause punctuation drops a
// pending trailing space from a preceding anchor label.
const DROP_PENDING_SPACE_PATTERN = /^[\s.,;:!?)\]]/

export const isHtmlText = (node: HtmlDomNode): node is HtmlText =>
  node.type === 'text'

export const isHtmlElement = (node: HtmlDomNode): node is HtmlElement =>
  node.type === 'tag'

export const isAbsoluteHttpUrl = (value: string): boolean => {
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export const hasClass = (node: HtmlElement, className: string): boolean => {
  const value = node.attribs?.class
  if (!value) return false
  return value.split(/\s+/).includes(className)
}

export const mentionFromHref = (href: string | undefined): string | null => {
  if (!href) return null
  try {
    const parsed = new URL(href.trim(), 'https://placeholder.invalid')
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const match = MENTION_HREF_PATH_PATTERN.exec(parsed.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}

// A Bluesky profile or hashtag link, the shape the AppView renders a mention
// or a tag as. Its visible text is the mention or tag itself, so the URL is
// not appended; any other link keeps its URL even when its label starts with
// `@` or `#`.
export const isBlueskyProfileOrHashtagUrl = (href: string): boolean => {
  if (!isBlueskyHostUrl(href)) return false
  try {
    const { pathname } = new URL(href)
    return /^\/(?:profile|hashtag)\/[^/]+\/?$/.test(pathname)
  } catch {
    return false
  }
}

export const isDisplayTextForHref = (label: string, href: string): boolean => {
  if (label === href) return true
  const candidates = new Set<string>([href])
  const withoutScheme = href.replace(/^https?:\/\//i, '')
  candidates.add(withoutScheme)
  candidates.add(withoutScheme.replace(/^www\./i, ''))
  try {
    const parsed = new URL(href)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const host = parsed.host
      const bareHost = host.startsWith('www.') ? host.slice(4) : host
      const pathAndSearch = `${parsed.pathname}${parsed.search}`
      const suffix = pathAndSearch === '/' ? '' : pathAndSearch
      candidates.add(`${host}${suffix}`)
      candidates.add(`${bareHost}${suffix}`)
      if (parsed.hash) {
        candidates.add(`${host}${suffix}${parsed.hash}`)
        candidates.add(`${bareHost}${suffix}${parsed.hash}`)
      }
    }
  } catch {
    // Non-URL or relative href: keep the string candidates collected above.
  }

  if (candidates.has(label)) return true
  const truncated = label.endsWith('…')
    ? label.slice(0, -1)
    : label.endsWith('...')
      ? label.slice(0, -3)
      : null
  if (truncated) {
    for (const candidate of candidates) {
      if (candidate.startsWith(truncated)) return true
    }
  }
  return false
}

/** A string's last character, keeping a surrogate pair (an emoji) whole. */
export const lastCharOf = (text: string): string => {
  const code = text.charCodeAt(text.length - 1)
  return code >= 0xdc00 && code <= 0xdfff && text.length > 1
    ? text.slice(-2)
    : text.slice(-1)
}

/**
 * Text built from many small appends whose tail can be read and trimmed
 * without scanning or copying what came before it, so a writer stays linear on
 * a large post (a whole-string `replace(/[ \t]+$/, '')` or `endsWith` per
 * element made a 1 MB remote post take tens of seconds).
 */
export class TextBuffer {
  private parts: string[] = []
  length = 0

  /** The last character (a whole surrogate pair), or '' when empty. */
  get lastChar(): string {
    const last = this.parts[this.parts.length - 1]
    return last ? lastCharOf(last) : ''
  }

  append(text: string) {
    if (!text) return
    this.parts.push(text)
    this.length += text.length
  }

  /** Remove up to `max` trailing characters that are in `chars`. */
  trimEnd(chars: string, max = Number.POSITIVE_INFINITY) {
    let removed = 0
    while (removed < max && this.parts.length > 0) {
      const last = this.parts[this.parts.length - 1]
      let end = last.length
      while (end > 0 && removed < max && chars.includes(last[end - 1])) {
        end -= 1
        removed += 1
      }
      if (end === last.length) return
      this.length -= last.length - end
      if (end > 0) {
        this.parts[this.parts.length - 1] = last.slice(0, end)
        return
      }
      this.parts.pop()
    }
  }

  /** How many times `char` ends the text, counting at most `max`. */
  countTrailing(char: string, max: number): number {
    let count = 0
    for (let part = this.parts.length - 1; part >= 0; part -= 1) {
      const text = this.parts[part]
      for (let index = text.length - 1; index >= 0; index -= 1) {
        if (count >= max || text[index] !== char) return count
        count += 1
      }
    }
    return count
  }

  toString(): string {
    if (this.parts.length > 1) this.parts = [this.parts.join('')]
    return this.parts[0] ?? ''
  }
}

const blockNewlines = (tag: string, insideList: boolean): number => {
  if (tag === 'li') return 1
  if (tag === 'ul' || tag === 'ol') return insideList ? 1 : 2
  return POLL_BLOCK_TAGS.has(tag) ? 2 : 0
}

type FallbackStackEntry =
  | { node: HtmlDomNode; pre: boolean; insideList: boolean }
  | { newlines: number }

type WalkPollHtmlOptions = {
  depth?: number
  preserveLeadingSpace?: boolean
}

export const walkPollHtmlNodes = (
  nodes: HtmlDomNode[],
  options: WalkPollHtmlOptions = {}
): string => {
  const { depth = 0, preserveLeadingSpace = false } = options
  const out = new TextBuffer()
  let pendingSpace = false
  const endsWithSpace = () => /\s/.test(out.lastChar)

  const trimTrailingHorizontalSpace = () => out.trimEnd(' \t')

  const appendText = (raw: string, pre = false) => {
    const text = pre ? raw : raw.replace(/\s+/g, ' ')
    if (!text) return
    const emitPending = pendingSpace && !DROP_PENDING_SPACE_PATTERN.test(text)
    pendingSpace = false
    if (emitPending && out.length > 0 && !endsWithSpace()) out.append(' ')
    if (pre) {
      out.append(text)
      return
    }
    const atBoundary =
      out.lastChar === '\n' ||
      out.lastChar === ' ' ||
      (out.length === 0 && !preserveLeadingSpace)
    out.append(atBoundary && text.startsWith(' ') ? text.slice(1) : text)
  }

  const appendUrl = (url: string, afterLabel = false) => {
    const needsSpace =
      afterLabel ||
      pendingSpace ||
      (out.length > 0 && !/[\s([]/.test(out.lastChar))
    pendingSpace = false
    if (needsSpace && out.length > 0 && !endsWithSpace()) out.append(' ')
    out.append(url)
  }

  const appendLineBreak = (pre: boolean) => {
    pendingSpace = false
    if (!pre) trimTrailingHorizontalSpace()
    out.append('\n')
  }

  const ensureNewlines = (count: number, trimTrailing = true) => {
    pendingSpace = false
    if (out.length === 0) return
    if (trimTrailing) trimTrailingHorizontalSpace()
    if (out.length === 0) return
    const trailing = out.countTrailing('\n', count)
    if (trailing < count) out.append('\n'.repeat(count - trailing))
  }

  const emitAnchor = (
    node: HtmlElement,
    pre: boolean,
    currentDepth: number
  ) => {
    const rawVisible = walkPollHtmlNodes(node.children, {
      depth: currentDepth + 1,
      preserveLeadingSpace: true
    })
    const hasLeadingSpace = /^\s/.test(rawVisible)
    const hasTrailingSpace = /\s$/.test(rawVisible)
    const visible = rawVisible.trim()

    const href = node.attribs?.href?.trim() ?? ''
    let text = visible
    let url = ''
    if (hasClass(node, 'mention')) {
      text = mentionFromHref(href) ?? visible
    } else if (
      !hasClass(node, 'hashtag') &&
      !(
        (visible.startsWith('@') || visible.startsWith('#')) &&
        isBlueskyProfileOrHashtagUrl(href)
      )
    ) {
      if (href && isAbsoluteHttpUrl(href)) {
        url = href
        if (isDisplayTextForHref(visible, href)) text = ''
      }
    }

    if (!text && !url) {
      if (hasLeadingSpace || hasTrailingSpace) appendText(' ', pre)
      return
    }
    if (hasLeadingSpace) appendText(' ', pre)
    if (text) appendText(text, pre)
    if (url) appendUrl(url, Boolean(text))
    if (hasTrailingSpace && out.length > 0 && !endsWithSpace()) {
      pendingSpace = true
    }
  }

  const visitIteratively = (
    list: HtmlDomNode[],
    initialPre: boolean,
    initialInsideList: boolean
  ) => {
    const stack: FallbackStackEntry[] = []
    for (let index = list.length - 1; index >= 0; index -= 1) {
      stack.push({
        node: list[index],
        pre: initialPre,
        insideList: initialInsideList
      })
    }

    while (stack.length > 0) {
      const entry = stack.pop()
      if (!entry) continue
      if ('newlines' in entry) {
        ensureNewlines(entry.newlines)
        continue
      }

      const { node, pre, insideList } = entry
      if (isHtmlText(node)) {
        appendText(node.data, pre)
        continue
      }
      if (!isHtmlElement(node)) continue

      const tag = node.name.toLowerCase()
      if (tag === 'br') {
        appendLineBreak(pre)
        continue
      }

      const newlines = blockNewlines(tag, insideList)
      if (newlines > 0) {
        ensureNewlines(newlines)
        stack.push({ newlines })
      }
      const childPre = pre || tag === 'pre'
      const childInsideList =
        insideList || tag === 'ul' || tag === 'ol' || tag === 'li'
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push({
          node: node.children[index],
          pre: childPre,
          insideList: childInsideList
        })
      }
    }
  }

  const visit = (
    list: HtmlDomNode[],
    pre: boolean,
    insideList: boolean,
    currentDepth: number
  ) => {
    if (currentDepth >= MAX_POLL_HTML_DEPTH) {
      visitIteratively(list, pre, insideList)
      return
    }

    for (const node of list) {
      if (isHtmlText(node)) {
        appendText(node.data, pre)
        continue
      }
      if (!isHtmlElement(node)) continue

      const tag = node.name.toLowerCase()
      if (tag === 'br') {
        appendLineBreak(pre)
        continue
      }
      if (tag === 'img') {
        const alt = (node.attribs?.alt ?? '').trim()
        const src = (node.attribs?.src ?? '').trim()
        const hasHttpSrc = isAbsoluteHttpUrl(src)
        const label = hasHttpSrc && alt === src ? '' : alt
        if (label) appendText(label, pre)
        if (hasHttpSrc) appendUrl(src, Boolean(label))
        continue
      }
      if (tag === 'a') {
        emitAnchor(node, pre, currentDepth)
        continue
      }
      if (tag === 'pre') {
        ensureNewlines(2)
        const start = out.length
        visit(node.children, true, false, currentDepth + 1)
        if (out.length > start && out.lastChar === '\n') out.trimEnd('\n', 1)
        if (out.length > start) ensureNewlines(2, false)
        continue
      }

      const newlines = blockNewlines(tag, insideList)
      if (newlines > 0) ensureNewlines(newlines)
      const childInsideList =
        insideList || tag === 'ul' || tag === 'ol' || tag === 'li'
      visit(node.children, pre, childInsideList, currentDepth + 1)
      if (newlines > 0) ensureNewlines(newlines)
    }
  }

  visit(nodes, false, false, depth)
  return out.toString()
}

// A poll stores rendered HTML (convertMarkdownText): walk the parsed DOM to
// recover full link/image URLs, full remote mention handles, block and list
// breaks, and decoded entities consistent with markdownToBlueskyPlainText.
export const pollHtmlToBlueskyPlainText = (html: string): string => {
  if (!html) return ''
  return walkPollHtmlNodes(htmlToDOM(html))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Paragraphs records.ts appends to a stored Bluesky post for embeds that are
// not attachments carry these labels when the post has no text of its own.
const BLUESKY_EMBED_LINK_LABELS = new Set(['Quoted post', 'Video on Bluesky'])

const nodeText = (nodes: HtmlDomNode[]): string =>
  nodes
    .map((node) => {
      if (isHtmlText(node)) return node.data
      if (!isHtmlElement(node)) return ''
      return node.name === 'br' ? '\n' : nodeText(node.children)
    })
    .join('')

const loneLinkLabel = (paragraph: HtmlElement): string | null => {
  const children = paragraph.children.filter(
    (child) => !isHtmlText(child) || child.data.trim() !== ''
  )
  const [only] = children
  return children.length === 1 && isHtmlElement(only) && only.name === 'a'
    ? nodeText(only.children)
    : null
}

// A stored Bluesky post (records.ts `blueskyPostToHtml`, then one paragraph
// per embed link) back to its record's own text, the text Bluesky edits:
// the first paragraph only, each link as the text it shows (a link Bluesky
// shortened stays short) and line breaks kept. A post with no text of its
// own starts with an embed's paragraph, which is left out.
export const blueskyStatusHtmlToRecordText = (html: string): string => {
  if (!html) return ''
  const [first] = htmlToDOM(html).filter(
    (node): node is HtmlElement => isHtmlElement(node) && node.name === 'p'
  )
  if (!first) return ''
  const label = loneLinkLabel(first)
  if (label !== null && BLUESKY_EMBED_LINK_LABELS.has(label)) return ''
  return nodeText(first.children)
}
