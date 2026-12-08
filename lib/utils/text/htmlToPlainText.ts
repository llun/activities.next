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

const SKIP_CONTENT_TAGS = new Set(['script', 'style'])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  hellip: '\u2026',
  bull: '\u2022',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  times: '\u00D7',
  divide: '\u00F7',
  laquo: '\u00AB',
  raquo: '\u00BB',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2'
}

const ENTITY_PATTERN = /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g

const decodeHtmlEntitiesOnce = (text: string): string => {
  if (!text.includes('&')) return text
  return text.replace(
    ENTITY_PATTERN,
    (match, hex?: string, dec?: string, named?: string) => {
      if (hex) {
        const codePoint = Number.parseInt(hex, 16)
        if (codePoint >= 0 && codePoint <= 0x10ffff) {
          try {
            return String.fromCodePoint(codePoint)
          } catch {
            return match
          }
        }
        return match
      }
      if (dec) {
        const codePoint = Number.parseInt(dec, 10)
        if (codePoint >= 0 && codePoint <= 0x10ffff) {
          try {
            return String.fromCodePoint(codePoint)
          } catch {
            return match
          }
        }
        return match
      }
      if (named) {
        return (
          NAMED_ENTITIES[named] ?? NAMED_ENTITIES[named.toLowerCase()] ?? match
        )
      }
      return match
    }
  )
}

const appendSpace = (parts: string[]) => {
  if (parts.length === 0 || parts[parts.length - 1] === ' ') return
  parts.push(' ')
}

const isTagNameStart = (ch: string) =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')

const isTagNameChar = (ch: string) =>
  isTagNameStart(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === ':'

/**
 * Iterative, zero-dependency HTML-to-plain-text converter.
 *
 * Strips all HTML tags, drops `<script>` and `<style>` contents, separates
 * `<br>` and block-level elements with spaces while preserving adjacent inline
 * elements without extra spaces, decodes HTML entities once, and collapses
 * whitespace. Runs in linear time without recursion so deeply nested hostile
 * markup cannot overflow the call stack.
 */
export const htmlToPlainText = (html: string | null | undefined): string => {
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

    if (tagName === 'br' || BLOCK_TAGS.has(tagName)) {
      appendSpace(parts)
    }

    i = tagEnd
  }

  return parts.join('').replace(/\s+/g, ' ').trim()
}
