import fs from 'fs'
import path from 'path'

// Guards for the words members read (docs/architecture.md, Surfaces, the
// "Copy" rule). Code keeps the protocol's names — `reblog`, `reblogs_count`,
// `Announce`, `/api/v1/instance`, the `instance.*` settings keys — but what a
// person reads says "repost" and "server", one word for each thing.
//
// The scan is textual: string literals (a sentence, or a capitalised word
// such as a label), JSX text between tags and lines of bare JSX text. Paths,
// dotted keys and CSS classes inside them are code and dropped. Comments,
// imports, server logs, tests, fixtures and the API routes are skipped.

const SOURCE_ROOTS = [
  'app',
  'lib/client',
  'lib/components',
  'lib/services/email/templates',
  'lib/services/notifications/pushNotification.ts'
]

// API routes answer apps, not members: their wording follows Mastodon's and
// ATProto's.
const SKIPPED_DIRECTORIES = new Set(['app/api', 'app/xrpc', '__fixtures__'])

// The app's own profile routes are called by this UI only, which shows their
// `{ error }` bodies as they are, so those bodies are copy.
const MEMBER_FACING_API = ['app/api/v1/actors']

const isSkippedFile = (relative: string) =>
  /\.test\.tsx?$/.test(relative) ||
  /testUtils\.tsx?$/.test(relative) ||
  /(^|\/)route\.ts$/.test(relative)

const collectSourceFiles = (entry: string, routesOnly = false): string[] => {
  const absolute = path.join(process.cwd(), entry)
  if (fs.statSync(absolute).isFile()) return [entry]
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((child) => {
    const relative = path.posix.join(entry, child.name)
    if (child.isDirectory()) {
      if (!routesOnly && SKIPPED_DIRECTORIES.has(relative)) return []
      if (SKIPPED_DIRECTORIES.has(child.name)) return []
      return collectSourceFiles(relative, routesOnly)
    }
    if (routesOnly) return child.name === 'route.ts' ? [relative] : []
    if (!/\.tsx?$/.test(child.name) || isSkippedFile(relative)) return []
    return [relative]
  })
}

type ScanMode =
  // Components and pages: every literal and JSX text, but not thrown errors.
  | 'copy'
  // The browser's API helpers: their thrown errors are shown to members.
  | 'client'
  // A route of the app's own UI: only its `error:` bodies.
  | 'api-errors'

const modeOf = (file: string): ScanMode => {
  if (file.startsWith('lib/client')) return 'client'
  if (MEMBER_FACING_API.some((root) => file.startsWith(`${root}/`))) {
    return 'api-errors'
  }
  return 'copy'
}

const STRING_LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`]*)`/g
// A line that is nothing but words: JSX text between tags.
const JSX_TEXT_LINE = /^[A-Za-z][^=;{}<>[\]`"]*$/
// Words between a tag's `>` and the next `<` on one line, `{…}` included.
const INLINE_JSX_TEXT = />((?:[^<>{}]|\{[^{}]*\})+)</g
// A `${…}` or `{…}` stands in as `_`, a word that is no banned word and keeps
// `Repost ${name}` two words.
const EXPRESSION = /\$?\{[^{}]*\}/g

// A token that is a path, a dotted key, a CSS class or an assignment is code
// even inside copy (`/api/v1/statuses/_`, `instance._`, `actor-card`).
const isCodeToken = (token: string) =>
  /[/=#]|\w\.\w|^\.\w|^[a-z0-9]+(-[a-z0-9]+)+$/.test(token)

const wordsOf = (text: string) =>
  text
    .replace(EXPRESSION, '_')
    .split(/\s+/)
    .filter((token) => token && !isCodeToken(token))
    .join(' ')

// Capitalised words that are names in code, each with where it comes from.
const CODE_WORDS = new Set<string>([])

// Copy is a sentence (two words or more) or one capitalised word: a label
// such as `label: 'Reposts'`. A lowercase single word is an identifier or a
// key; a capitalised one is never a banned word in code, except the ones
// listed in CODE_WORDS.
const isCopy = (text: string) => {
  const words = text.split(' ').filter((word) => word !== '_')
  if (words.length === 0) return false
  if (text.includes(' ')) return words.some((word) => /[A-Za-z]{2}/.test(word))
  return /^[A-Z][a-z]+$/.test(text) && !CODE_WORDS.has(text)
}

// A line of words that is still code: a statement, a call, a condition, an
// object key or type member, a list of identifiers.
const isCodeShaped = (text: string) =>
  /[=;]|&&|\|\||\?\?|\w\(|\w\.\w/.test(text) ||
  /^(return|const|let|await|throw|case|export|type|if|else|from)\b/.test(
    text
  ) ||
  /^[\w$]+\??:\s/.test(text) ||
  /^[a-z_$][\w$]*(,\s*[a-z_$][\w$]*)*,?$/.test(text)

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

const literalsOf = (source: string) =>
  [...source.matchAll(STRING_LITERAL)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? ''
  )

// Every piece of copy in one source file, one entry per literal or text.
const extractCopy = (
  file: string,
  source: string,
  mode: ScanMode = modeOf(file)
): CopyLine[] =>
  withoutBlockComments(source)
    .split('\n')
    .flatMap((rawLine, index, lines) => {
      // A trailing `// …` comment; `https://` has no space before it.
      const line = rawLine.replace(/\s\/\/\s.*$/, '')
      const trimmed = line.trim()
      if (/^(\/\/|\*|\/\*|\{\/\*|import\b)/.test(trimmed)) return []
      if (/\blogger\./.test(trimmed)) return []
      if (mode !== 'client' && /new Error\(/.test(trimmed)) return []
      const previous = lines.slice(Math.max(0, index - 3), index)
      // A server log line (`logger.warn({ message: '…' })`) is for operators.
      if (
        /^message:/.test(trimmed) &&
        previous.some((l) => /\blogger\./.test(l))
      )
        return []
      if (
        mode === 'api-errors' &&
        !/\berror:/.test(trimmed) &&
        !/\berror:\s*$/.test(previous.at(-1) ?? '')
      ) {
        return []
      }
      const literals = literalsOf(line)
      const jsx = file.endsWith('.tsx') && mode === 'copy'
      const inline = jsx
        ? [...line.matchAll(INLINE_JSX_TEXT)]
            .map((match) => match[1])
            // `{' '}` is a space, not a literal to keep.
            .map((text) => text.replace(/\{\s*(['"])\s*\1\s*\}/g, ' '))
            .filter((text) => !isCodeShaped(text.trim()))
        : []
      // `Reposted by{' '}`: the words, with the expressions beside them as `_`.
      const words = trimmed.replace(EXPRESSION, ' _ ').trim()
      const textLine =
        jsx && JSX_TEXT_LINE.test(words) && !isCodeShaped(words) ? [words] : []
      return [...literals, ...inline, ...textLine]
        .map(wordsOf)
        .filter(isCopy)
        .map((text) => ({ file, line: index + 1, text }))
    })

// Every quoted value an `<EmptyState title=…>` can take: a plain string or
// each branch of a `{…}` expression.
const emptyStateTitles = (source: string): string[] =>
  [...source.matchAll(/<EmptyState\b/g)].flatMap((match) => {
    let depth = 0
    let quote = ''
    let index = (match.index ?? 0) + match[0].length
    let tagEnd = source.length
    for (; index < source.length; index += 1) {
      const char = source[index]
      if (quote) {
        if (char === '\\') index += 1
        else if (char === quote) quote = ''
      } else if (`'"\``.includes(char)) quote = char
      else if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      else if (char === '>' && depth === 0) {
        tagEnd = index
        break
      }
    }
    const tag = source.slice(match.index, tagEnd)
    const title = /\btitle=/.exec(tag)
    if (!title) return []
    const rest = tag.slice(title.index + title[0].length)
    if (!rest.startsWith('{'))
      return literalsOf(rest.split('\n')[0]).slice(0, 1)
    let braces = 0
    let end = 0
    for (; end < rest.length; end += 1) {
      if (rest[end] === '{') braces += 1
      if (rest[end] === '}' && --braces === 0) break
    }
    return literalsOf(rest.slice(0, end + 1)).map((text) =>
      text.replace(EXPRESSION, '_')
    )
  })

const emptyStateTitlesWithPeriod = (source: string) =>
  emptyStateTitles(source).filter((title) => /\.$/.test(title.trim()))

// `aria-description` is a screen reader's text, held to no period rule.
const descriptionsWithoutPeriod = (source: string) =>
  [...source.matchAll(/(?<!-)\b(description|hint|help)="([^"]*)"/g)]
    // A trailing `:shortcode:` is the thing a person types, not a colon.
    .filter(([, , text]) => !/([.?!…]|:\w+:)$/.test(text))
    .map(([, prop, text]) => `${prop}="${text}"`)

// Copy that holds a banned word on purpose, each with its reason.
const ALLOWED: RegExp[] = [
  // The client's own error for "the signed-in profile switched mid-request",
  // compared by the import and moving forms, never shown.
  /^Actor changed$/
]

const BANNED = {
  repost: /\b(un)?(boost(s|ed|ing)?|reblog(s|ged|bed|bing)?)\b/i,
  server: /\binstances?\b/i,
  posts: /\bstatuses\b/i,
  profile: /\bactors?\b/i
}

const files = [
  ...SOURCE_ROOTS.flatMap((root) => collectSourceFiles(root)),
  ...MEMBER_FACING_API.flatMap((root) => collectSourceFiles(root, true))
]

const read = (file: string) =>
  fs.readFileSync(path.join(process.cwd(), file), 'utf8')

const copyLines: CopyLine[] = files.flatMap((file) =>
  extractCopy(file, read(file))
)

const offendersOf = (word: RegExp, allowed: RegExp[] = ALLOWED) =>
  copyLines
    .filter(({ text }) => word.test(text))
    .filter(({ text }) => !allowed.some((pattern) => pattern.test(text)))
    .map(({ file, line, text }) => `${file}:${line} — ${text.trim()}`)

const textsOf = (source: string, file = 'fixture.tsx', mode?: ScanMode) =>
  extractCopy(file, source, mode).map(({ text }) => text)

describe('the copy extractor', () => {
  it('keeps a capitalised one-word label or title', () => {
    expect(
      textsOf(`const tab = { label: 'Reblogs', title: 'Reblogged' }`)
    ).toEqual(['Reblogs', 'Reblogged'])
  })

  it('drops lowercase keys and identifiers', () => {
    expect(
      textsOf(`const key = 'statuses'\nconst kind = 'actor'\nx === "reblog"`)
    ).toEqual([])
  })

  it('keeps the words of a template literal around its expressions', () => {
    expect(textsOf('const label = `Boost ${name}`')).toEqual(['Boost _'])
    expect(textsOf('const label = `${count} reblogs`')).toEqual(['_ reblogs'])
  })

  it('drops paths, dotted keys and CSS classes', () => {
    expect(
      textsOf(
        [
          'fetch(`/api/v1/statuses/${id}/reblog`)',
          'const key = `instance.${name}`',
          `const text = 'Show actor-card details'`
        ].join('\n')
      )
    ).toEqual(['Show details'])
  })

  it('reads JSX text on the same line as its tags', () => {
    expect(
      textsOf(
        `<span>Boosted by</span>\n<h3>Instance details</h3>\n<p>{count} reblogs</p>`
      )
    ).toEqual(['Boosted by', 'Instance details', '_ reblogs'])
  })

  it('reads JSX text lines with brackets, apostrophes and a trailing comma', () => {
    expect(
      textsOf(
        [
          '  <p>',
          "    This server's actors (and their statuses),",
          '  </p>'
        ].join('\n')
      )
    ).toContain("This server's actors (and their statuses),")
  })

  it('leaves code lines, comparisons and comments alone', () => {
    expect(
      textsOf(
        [
          '  actor, statuses,',
          '  statuses: actor.statuses,',
          '  const n = list.length > 0 && statuses.length < 3',
          '  doSomething(actor, statuses)',
          '  // Boost the instance count',
          '  {/* Reblogged actors */}'
        ].join('\n')
      )
    ).toEqual([])
  })

  it('skips server logs and, outside the client, thrown errors', () => {
    const source = [
      `logger.warn({ message: 'Actor not found' })`,
      `throw new Error('Actor not found')`
    ].join('\n')
    expect(textsOf(source, 'lib/components/x.ts')).toEqual([])
    expect(textsOf(source, 'lib/client/x.ts')).toEqual(['Actor not found'])
  })

  it('reads only the error bodies of a member-facing route', () => {
    expect(
      textsOf(
        [
          `logger.info({ message: 'Deleting actor' })`,
          `const label = 'Actor lookup'`,
          `data: { error: 'Actor not found' },`,
          'data: {',
          '  error:',
          `    'Cannot switch to an actor'`,
          '}'
        ].join('\n'),
        'app/api/v1/actors/x/route.ts'
      )
    ).toEqual(['Actor not found', 'Cannot switch to an actor'])
  })

  it('finds every quoted branch of an empty-state title', () => {
    expect(
      emptyStateTitlesWithPeriod(
        [
          '<EmptyState',
          "  title={n === 0 ? 'No gear yet.' : `No ${kind} gear`}",
          '  description="Add a bike."',
          '/>',
          '<EmptyState title="Nothing here." />',
          '<EmptyState title="Nothing here" action={<b>Retry.</b>} />'
        ].join('\n')
      )
    ).toEqual(['No gear yet.', 'Nothing here.'])
  })

  it('holds descriptions, hints and help to a period, not aria-description', () => {
    expect(
      descriptionsWithoutPeriod(
        '<X description="Done" hint="Ok." aria-description="Opens a menu" />'
      )
    ).toEqual(['description="Done"'])
  })
})

describe('member-facing copy', () => {
  it('scans the app and the shared components', () => {
    // A bad root would let every assertion below pass on nothing.
    expect(files.length).toBeGreaterThan(500)
    expect(copyLines.length).toBeGreaterThan(2000)
    expect(files).toContain('app/api/v1/actors/delete/route.ts')
  })

  it('calls the action "repost", never boost or reblog', () => {
    expect(offendersOf(BANNED.repost)).toEqual([])
  })

  it('says "server", never "instance"', () => {
    expect(offendersOf(BANNED.server)).toEqual([])
  })

  it('says "posts", never "statuses"', () => {
    expect(offendersOf(BANNED.posts)).toEqual([])
  })

  it('says "profile" or "account", never "actor"', () => {
    expect(offendersOf(BANNED.profile)).toEqual([])
  })

  it('gives empty-state titles no trailing period', () => {
    const offenders = files
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) =>
        emptyStateTitlesWithPeriod(read(file)).map(
          (title) => `${file} — ${title}`
        )
      )
    expect(offenders).toEqual([])
  })

  it('ends page, section and field descriptions and hints with a period', () => {
    const offenders = files
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) =>
        descriptionsWithoutPeriod(read(file)).map((text) => `${file} — ${text}`)
      )
    expect(offenders).toEqual([])
  })
})
