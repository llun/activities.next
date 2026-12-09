const BLOCK_TAGS = new Set([
  'blockquote',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'ol',
  'p',
  'pre',
  'ul'
])

const SKIP_CONTENT_TAGS = new Set([
  'noscript',
  'option',
  'script',
  'style',
  'textarea'
])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201D',
  ldquo: '\u201C',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  bull: '\u2022',
  middot: '\u00B7',
  laquo: '\u00AB',
  raquo: '\u00BB',
  times: '\u00D7',
  divide: '\u00F7',
  plusmn: '\u00B1',
  deg: '\u00B0',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  sect: '\u00A7',
  para: '\u00B6',
  dagger: '\u2020',
  Dagger: '\u2021',
  larr: '\u2190',
  rarr: '\u2192',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  lArr: '\u21D0',
  rArr: '\u21D2',
  shy: '\u00AD',
  zwj: '\u200D',
  zwnj: '\u200C',
  thinsp: '\u2009',
  ensp: '\u2002',
  emsp: '\u2003'
}

const ENTITY_PATTERN = /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]*));/g

const decodeHtmlEntitiesOnce = (text: string): string => {
  if (!text.includes('&')) return text
  return text.replace(ENTITY_PATTERN, (match, hex, dec, named) => {
    if (hex || dec) {
      const codePoint = Number.parseInt(hex || dec, hex ? 16 : 10)
      if (
        !Number.isFinite(codePoint) ||
        codePoint <= 0 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        return '\uFFFD'
      }
      return String.fromCodePoint(codePoint)
    }
    if (named && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, named)) {
      return NAMED_ENTITIES[named]
    }
    return match
  })
}

const extractAltAttribute = (tagHtml: string): string | null => {
  const match = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(
    tagHtml
  )
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? null
}

const appendSpace = (parts: string[]) => {
  if (parts.length === 0 || parts[parts.length - 1] === ' ') return
  parts.push(' ')
}

const isTagNameStart = (ch: string) =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')

const isTagNameChar = (ch: string) =>
  isTagNameStart(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === ':'

export interface HtmlToPlainTextOptions {
  /** Preserve `alt` text of `<img>` tags (for example custom emoji `:shortcode:`). */
  preserveEmojiAlt?: boolean
}

/**
 * Iterative HTML-to-plain-text converter.
 *
 * Strips all HTML tags, drops `<script>`, `<style>`, `<textarea>`, `<option>`,
 * and `<noscript>` contents, separates `<br>` and block-level elements with
 * spaces while preserving adjacent inline elements without extra spaces,
 * decodes HTML entities in a single pass, and collapses whitespace. Runs in
 * linear time without recursion so deeply nested hostile markup cannot overflow
 * the call stack.
 */
export const htmlToPlainText = (
  html: string | null | undefined,
  options?: HtmlToPlainTextOptions
): string => {
  if (!html) return ''

  const len = html.length
  const parts: string[] = []
  let i = 0
  let skipUntilTag: string | null = null

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      if (!skipUntilTag) {
        parts.push(decodeHtmlEntitiesOnce(html.slice(i)))
      }
      break
    }

    if (lt > i && !skipUntilTag) {
      parts.push(decodeHtmlEntitiesOnce(html.slice(i, lt)))
    }

    // HTML comment: <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      i = endComment === -1 ? len : endComment + 3
      continue
    }

    // Check if this `<` starts a valid-looking tag (`<tag`, `</tag`, `<!...`, `<?...`)
    let p = lt + 1
    const isClosing = p < len && html[p] === '/'
    if (isClosing) p++

    if (
      p >= len ||
      (!isTagNameStart(html[p]) && html[p] !== '!' && html[p] !== '?')
    ) {
      if (!skipUntilTag) {
        parts.push('<')
      }
      i = lt + 1
      continue
    }

    const nameStart = p
    while (p < len && isTagNameChar(html[p])) {
      p++
    }
    const tagName = html.slice(nameStart, p).toLowerCase()

    // Advance to the closing `>`, respecting quoted attribute values
    let quote: string | null = null
    while (p < len) {
      const ch = html[p]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      p++
    }
    const tagEnd = p < len ? p + 1 : len

    if (skipUntilTag) {
      if (isClosing && tagName === skipUntilTag) {
        skipUntilTag = null
      }
      i = tagEnd
      continue
    }

    if (!isClosing && SKIP_CONTENT_TAGS.has(tagName)) {
      // Self-closing `<script/>` does not open a skipped block
      const selfClosing = tagEnd >= 2 && html[tagEnd - 2] === '/'
      if (!selfClosing) {
        skipUntilTag = tagName
      }
      i = tagEnd
      continue
    }

    if (!isClosing && tagName === 'img' && options?.preserveEmojiAlt) {
      const alt = extractAltAttribute(html.slice(lt, tagEnd))
      if (alt) {
        const decodedAlt = decodeHtmlEntitiesOnce(alt)
        if (/^:[^\s:]+:$/.test(decodedAlt)) {
          parts.push(decodedAlt)
        }
      }
      i = tagEnd
      continue
    }

    if (tagName === 'br' || BLOCK_TAGS.has(tagName)) {
      appendSpace(parts)
    }

    i = tagEnd
  }

  return parts.join('').replace(/\s+/g, ' ').trim()
}
