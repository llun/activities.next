import fs from 'fs'
import path from 'path'

// Guards for the words members read (docs/architecture.md, Surfaces, the
// "Copy" rule). Code keeps the protocol's names — `reblog`, `reblogs_count`,
// `Announce`, `/api/v1/instance`, the `instance.*` settings keys — but what a
// person reads says "repost" and "server", one word for each thing.
//
// The scan is textual: string literals that hold a space (a sentence or a
// label, not an identifier or a key) and lines of bare JSX text. Comments,
// imports, tests, fixtures and the API routes are skipped.

const SOURCE_ROOTS = [
  'app',
  'lib/components',
  'lib/services/email/templates',
  'lib/services/notifications/pushNotification.ts'
]

// API routes answer apps, not members: their wording follows Mastodon's and
// ATProto's.
const SKIPPED_DIRECTORIES = new Set(['app/api', 'app/xrpc', '__fixtures__'])

const isSkippedFile = (relative: string) =>
  /\.test\.tsx?$/.test(relative) ||
  /testUtils\.tsx?$/.test(relative) ||
  /(^|\/)route\.ts$/.test(relative)

const collectSourceFiles = (entry: string): string[] => {
  const absolute = path.join(process.cwd(), entry)
  if (fs.statSync(absolute).isFile()) return [entry]
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((child) => {
    const relative = path.posix.join(entry, child.name)
    if (child.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(relative)) return []
      if (SKIPPED_DIRECTORIES.has(child.name)) return []
      return collectSourceFiles(relative)
    }
    if (!/\.tsx?$/.test(child.name) || isSkippedFile(relative)) return []
    return [relative]
  })
}

const files = SOURCE_ROOTS.flatMap(collectSourceFiles)

const STRING_LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`]*)`/g
// A line that is nothing but words: JSX text between tags.
const JSX_TEXT_LINE = /^[A-Za-z][^=;(){}<>[\]`'"]*$/

interface CopyLine {
  file: string
  line: number
  text: string
}

// A block comment that opens a line (JSX `{/* … */}` included), blanked line
// for line so the numbers still match. One opened mid-line is left: `image/*`
// in a string would otherwise swallow the code after it.
const withoutBlockComments = (source: string) =>
  source.replace(/^(\s*\{?)\/\*[\s\S]*?\*\//gm, (comment) =>
    comment.replace(/[^\n]/g, ' ')
  )

// Every piece of copy in the scanned files, one entry per literal or line.
const copyLines: CopyLine[] = files.flatMap((file) =>
  withoutBlockComments(fs.readFileSync(path.join(process.cwd(), file), 'utf8'))
    .split('\n')
    .flatMap((source, index, lines) => {
      const trimmed = source.trim()
      if (/^(\/\/|\*|\/\*|\{\/\*|import\b)/.test(trimmed)) return []
      if (/\blogger\.|new Error\(/.test(trimmed)) return []
      // A server log line (`logger.warn({ message: '…' })`) is for operators.
      if (
        /^message:/.test(trimmed) &&
        lines
          .slice(Math.max(0, index - 3), index)
          .some((l) => /\blogger\./.test(l))
      ) {
        return []
      }
      const literals = [...source.matchAll(STRING_LITERAL)]
        .map((match) => match[1] ?? match[2] ?? match[3] ?? '')
        // `${…}` parts are code, not copy.
        .map((text) => text.replace(/\$\{[^}]*\}/g, ' '))
        .filter((text) => / /.test(text.trim()))
      // `Reposted by{' '}`: the words, without the expressions beside them.
      const words = trimmed.replace(/\{[^{}]*\}/g, ' ').trim()
      const jsxText =
        file.endsWith('.tsx') &&
        JSX_TEXT_LINE.test(words) &&
        // An object key or type member (`count: boosts,`) is code.
        !/^[\w$]+\??:\s/.test(words) &&
        // A statement or a bare expression (`segment.statuses`) is code too.
        / /.test(words) &&
        !/^(return|const|let|await|throw|case|export|type)\b/.test(words) &&
        !/\w\.\w/.test(words) &&
        !/(,|&&|\|\|)$/.test(words)
          ? [words]
          : []
      return [...literals, ...jsxText].map((text) => ({
        file,
        line: index + 1,
        text
      }))
    })
)

// Copy that holds a banned word on purpose, each with its reason.
const ALLOWED: RegExp[] = [
  // The client's own error for "the signed-in profile switched mid-request",
  // compared by the import and moving forms, never shown.
  /^Actor changed$/
]

const offendersOf = (word: RegExp, allowed: RegExp[] = ALLOWED) =>
  copyLines
    .filter(({ text }) => word.test(text))
    .filter(({ text }) => !allowed.some((pattern) => pattern.test(text)))
    .map(({ file, line, text }) => `${file}:${line} — ${text.trim()}`)

describe('member-facing copy', () => {
  it('scans the app and the shared components', () => {
    // A bad root would let every assertion below pass on nothing.
    expect(files.length).toBeGreaterThan(500)
    expect(copyLines.length).toBeGreaterThan(2000)
  })

  it('calls the action "repost", never boost or reblog', () => {
    expect(
      offendersOf(/\b(un)?(boost(s|ed|ing)?|reblog(s|ged|bed|bing)?)\b/i)
    ).toEqual([])
  })

  it('says "server", never "instance"', () => {
    expect(offendersOf(/\binstances?\b/i)).toEqual([])
  })

  it('says "posts", never "statuses"', () => {
    expect(offendersOf(/\bstatuses\b/i)).toEqual([])
  })

  it('says "profile" or "account", never "actor"', () => {
    expect(offendersOf(/\bactors?\b/i)).toEqual([])
  })

  it('gives empty-state titles no trailing period', () => {
    const offenders = files.flatMap((file) => {
      if (!file.endsWith('.tsx')) return []
      const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
      return [
        ...source.matchAll(
          /<EmptyState\b[^>]*?\btitle=\{?(['"`])([^'"`]*\.)\1/g
        )
      ].map((match) => `${file} — ${match[2]}`)
    })
    expect(offenders).toEqual([])
  })

  it('ends page, section and field descriptions and hints with a period', () => {
    const offenders = files.flatMap((file) => {
      if (!file.endsWith('.tsx')) return []
      const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
      return (
        [...source.matchAll(/\b(description|hint|help)="([^"]*)"/g)]
          // A trailing `:shortcode:` is the thing a person types, not a colon.
          .filter(([, , text]) => !/([.?!…]|:\w+:)$/.test(text))
          .map(([, prop, text]) => `${file} — ${prop}="${text}"`)
      )
    })
    expect(offenders).toEqual([])
  })
})
