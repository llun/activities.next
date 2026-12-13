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
// for a post's Bluesky copy and Mastodon's `text`, and by the composer when it
// edits a post stored as HTML. No server-only imports: client code uses it.

type HtmlDomNode = DOMNode | HtmlElement['children'][number]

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

const isHtmlText = (node: HtmlDomNode): node is HtmlText => node.type === 'text'

const isHtmlElement = (node: HtmlDomNode): node is HtmlElement =>
  node.type === 'tag'

const isAbsoluteHttpUrl = (value: string): boolean => {
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

const hasClass = (node: HtmlElement, className: string): boolean => {
  const value = node.attribs?.class
  if (!value) return false
  return value.split(/\s+/).includes(className)
}

const mentionFromHref = (href: string | undefined): string | null => {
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
const isBlueskyProfileOrHashtagUrl = (href: string): boolean => {
  if (!isBlueskyHostUrl(href)) return false
  try {
    const { pathname } = new URL(href)
    return /^\/(?:profile|hashtag)\/[^/]+\/?$/.test(pathname)
  } catch {
    return false
  }
}

const isDisplayTextForHref = (label: string, href: string): boolean => {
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

const walkPollHtmlNodes = (
  nodes: HtmlDomNode[],
  options: WalkPollHtmlOptions = {}
): string => {
  const { depth = 0, preserveLeadingSpace = false } = options
  let out = ''
  let pendingSpace = false

  const trimTrailingHorizontalSpace = () => {
    out = out.replace(/[ \t]+$/, '')
  }

  const appendText = (raw: string, pre = false) => {
    const text = pre ? raw : raw.replace(/\s+/g, ' ')
    if (!text) return
    const emitPending = pendingSpace && !DROP_PENDING_SPACE_PATTERN.test(text)
    pendingSpace = false
    if (emitPending && out && !/\s$/.test(out)) out += ' '
    if (pre) {
      out += text
      return
    }
    const atBoundary =
      out.endsWith('\n') || out.endsWith(' ') || (!out && !preserveLeadingSpace)
    out += atBoundary && text.startsWith(' ') ? text.slice(1) : text
  }

  const appendUrl = (url: string, afterLabel = false) => {
    const needsSpace =
      afterLabel || pendingSpace || (out.length > 0 && !/[\s([]$/.test(out))
    pendingSpace = false
    if (needsSpace && out.length > 0 && !/\s$/.test(out)) out += ' '
    out += url
  }

  const appendLineBreak = (pre: boolean) => {
    pendingSpace = false
    if (!pre) trimTrailingHorizontalSpace()
    out += '\n'
  }

  const ensureNewlines = (count: number, trimTrailing = true) => {
    pendingSpace = false
    if (!out) return
    if (trimTrailing) trimTrailingHorizontalSpace()
    if (!out) return
    let trailing = 0
    while (trailing < out.length && out[out.length - 1 - trailing] === '\n') {
      trailing += 1
    }
    if (trailing < count) out += '\n'.repeat(count - trailing)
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
    if (hasTrailingSpace && out && !/\s$/.test(out)) pendingSpace = true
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
        if (out.length > start && out.endsWith('\n')) out = out.slice(0, -1)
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
  return out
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

// A local note stores the Markdown its author typed; a poll stores rendered
// HTML, and so does a post that arrived as HTML (an import, an older post).
// Stored HTML always opens with a block or inline tag, which typed Markdown
// does not.
const STORED_HTML_PATTERN =
  /^\s*<(?:p|div|span|br|a|blockquote|ul|ol|pre|h[1-6])(?:[\s/>])/i

export const looksLikeStoredHtml = (text: string): boolean =>
  STORED_HTML_PATTERN.test(text)

/**
 * The text a person edits for a stored post: a note's Markdown as stored, and
 * a poll's or an HTML-stored post's text as plain text, never its markup.
 */
export const getEditableText = (status: {
  type: string
  text?: string | null
}): string => {
  const text = status.text ?? ''
  return status.type === 'Poll' || looksLikeStoredHtml(text)
    ? pollHtmlToBlueskyPlainText(text)
    : text
}
