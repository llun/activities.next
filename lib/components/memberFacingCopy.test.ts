import fs from 'fs'
import path from 'path'

// Guards for the words members read (docs/architecture.md, Surfaces, the
// "Copy" rule). Code keeps the protocol's names — `reblog`, `reblogs_count`,
// `Announce`, `/api/v1/instance`, the `instance.*` settings keys — but what a
// person reads says "repost" and "server", one word for each thing.
//
// The scan is textual: string literals (a sentence, a capitalised word such
// as a label, or a lowercase noun a count or label shows), JSX text between
// tags and lines of bare JSX text. Paths, dotted keys and CSS classes inside
// them are code and dropped. Comments, imports, server logs, tests, fixtures
// and the API routes are skipped.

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
// A lowercase one-word literal that is still copy: the noun of
// `pluralNoun(n, 'repost')`, the value of a copy key (`noun:`, `label:`,
// `title:`, `…Label:`, `…Title:`, a ternary there included), the branches of
// a ternary on a count (`n === 1 ? …`), and the branches of a ternary that
// picks between a word and its plural (`n === 1 ? 'repost' :
// 'reposts'`, `single ? 'repost' : 'reposts'`, on one line or wrapped onto
// two). Prettier spaces a ternary's `?` and `:`, never a type's `x?: 'a'`. A
// ternary between two identifiers (`reblogged ? 'unreblog' : 'reblog'`) is
// code, however Prettier wraps it.
const COPY_KEY = /\b(?:noun|label|title|[a-z]\w*(?:Label|Title)):\s/
const NOUN_LITERAL =
  /(?:\bpluralNoun\([^()]*,\s*|\b(?:noun|label|title|[a-z]\w*(?:Label|Title)):\s*)(['"])([a-z]+)\1/g
const TERNARY_NOUN = /(?:^|\s)[?:]\s*(['"])([a-z]+)\1/g
const TERNARY_PAIR = /\s\?\s*(['"])([a-z]+)\1\s*:\s*(['"])([a-z]+)\3/g
// A condition that compares a count (`n === 1`, `total > 0 && …`): its
// branches are copy even when only one was renamed (`'repost' : 'boosts'`).
const COUNT_CONDITION = /(?:[!=]==?|[<>]=?)\s*\d+\b/
const COUNT_TERNARY = /(?:[!=]==?|[<>]=?)\s*\d+\b[^?]*\s\?\s/
const WRAPPED_BRANCH = /^\s*([?:])\s*(['"])([a-z]+)\2/
const isPluralPair = (a: string, b: string) =>
  [`${a}s`, `${a}es`].includes(b) || [`${b}s`, `${b}es`].includes(a)
// A line that is nothing but words: JSX text between tags. It may open with
// an expression (`{count} reposts`), which stands in as `_`.
const JSX_TEXT_LINE = /^(_\s+)*[A-Za-z][^=;{}<>[\]`"]*$/
// Words between a tag's `>` and the next `<` on one line, `{…}` included.
const INLINE_JSX_TEXT = />((?:[^<>{}]|\{[^{}]*\})+)</g
// A `${…}` or `{…}` stands in as `_`, a word that is no banned word and keeps
// `Repost ${name}` two words.
const EXPRESSION = /\$?\{[^{}]*\}/g

// A token that is a path, a dotted key, a CSS class, an assignment or a
// snake_case name is code even inside copy (`/api/v1/statuses/_`,
// `instance._`, `actor-card`).
const isCodeToken = (token: string) =>
  /[/=#]|\w\.\w|^\.\w|^[a-z0-9]+(-[a-z0-9]+)+$/.test(token) ||
  // A snake_case or SCREAMING_SNAKE name (`ACTIVITIES_ALLOW_ACTOR_DOMAINS`,
  // `statuses_count`); `boost_`, a word before an expression, is not one.
  /^[A-Za-z0-9]+(_[A-Za-z0-9]+)+[,.;:]?$/.test(token)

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

// A line of words that is still code: a statement, a call, a condition, a
// ternary, arithmetic, an object key or type member, a list of identifiers.
// Prettier wraps prose so a line can open with `from`, `if`, `type`, `case`,
// `else` or `for`; that is code only before `(`, `{` or `=`, or as a
// `case …:`. A dotted word (`e.g.`, `bsky.social`) is dropped by
// `isCodeToken`, not the whole line. A key is a lowercase one or one holding a
// single value (`Reblog: 'reblog',`); a capitalised word before more words or
// before one expression is a prose label (`Note: …`, `Reposts: {count}`).
const isCodeShaped = (text: string) =>
  /[=;]|&&|\|\||\?\?|\w\(|\w\?\.|(^|(?<!_)\s)[?:](\s|$)/.test(text) ||
  /\b(instanceof|typeof|keyof)\b|^[a-z_$][\w$]*\s+as\s+[\w$]+,?$/.test(text) ||
  /^[-+*/]\s|\s[-+*/],?$/.test(wordsOf(text)) ||
  /^(return|const|let|await|throw|export|import|async)\b/.test(text) ||
  /^(interface|function|enum)\s+[\w$]+/.test(text) ||
  /^(case|type|if|else|from|for|while|switch)\b\s*[({=]/.test(text) ||
  /^(case\b.*:|else\s+if\b.*|type\s+[A-Z][\w$]*|new\s+[A-Z][\w$]*)$/.test(
    text
  ) ||
  /^[a-z_$][\w$]*\??:\s/.test(text) ||
  (/^[\w$]+\??:\s+(\S+|(['"]).*\2,?|new\b.*)$/.test(text) &&
    !/^[A-Z][a-z]+:\s+_$/.test(text)) ||
  /^[a-z_$][\w$]*(,\s*[a-z_$][\w$]*)*,?$/.test(text)

// Lines that are code whatever words they hold: the names of a multi-line
// `import {…} from` or `export {…}`, and the type arguments of a call or type
// that Prettier wrapped (`useState<\n  Actor\n>(null)`).
// A capitalised key whose value is an object that opens with a key
// (`Actor: { label: 'Profile' }`, `Instance: { name: string }`) is a map entry
// or type member, not a label before an expression (`Reposts: {count}`,
// `Reposts: {n > 0 ? n : 'none'}`).
const isObjectEntry = (raw: string) =>
  /^[A-Z]\w*\??:\s+\{\s*(?:[\w$]+\??:\s|[\w$]+,|\[)[^{}]*\}[,;]?$/.test(
    raw.trim()
  )

const codeBlockLines = (lines: string[]) => {
  const skipped = new Set<number>()
  let inNames = false
  let typeDepth = 0
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (inNames) {
      skipped.add(index)
      if (trimmed.startsWith('}')) inNames = false
      return
    }
    if (/^(import|export)(\s+type)?\s*\{$/.test(trimmed)) {
      skipped.add(index)
      inNames = true
      return
    }
    if (typeDepth > 0) {
      skipped.add(index)
      if (trimmed.startsWith('>')) typeDepth -= 1
    }
    if (/[\w$]<$/.test(trimmed)) typeDepth += 1
  })
  return skipped
}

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

const nounsOf = (lines: string[], index: number) => {
  const line = lines[index]
  const nouns = [...line.matchAll(NOUN_LITERAL)].map((match) => match[2])
  if (COPY_KEY.test(line) || COUNT_TERNARY.test(line)) {
    nouns.push(...[...line.matchAll(TERNARY_NOUN)].map((match) => match[2]))
  }
  for (const match of line.matchAll(TERNARY_PAIR)) {
    if (isPluralPair(match[2], match[4])) nouns.push(match[2], match[4])
  }
  // A ternary Prettier wrapped: `? 'repost'` above `: 'reposts'`.
  const branch = WRAPPED_BRANCH.exec(line)
  const other = WRAPPED_BRANCH.exec(
    (branch?.[1] === '?' ? lines[index + 1] : lines[index - 1]) ?? ''
  )
  if (branch && other && branch[1] !== other[1]) {
    // The condition sits on the line above the `?` branch.
    const condition = lines[index - (branch[1] === '?' ? 1 : 2)] ?? ''
    if (isPluralPair(branch[3], other[3]) || COUNT_CONDITION.test(condition)) {
      nouns.push(branch[3])
    }
  }
  return [...new Set(nouns)]
}

// JSX text that reads as words, not code.
const isTextLine = (text: string) =>
  JSX_TEXT_LINE.test(text) && !isCodeShaped(text)

// Every piece of copy in one source file, one entry per literal or text.
const extractCopy = (
  file: string,
  source: string,
  mode: ScanMode = modeOf(file)
): CopyLine[] => {
  const lines = withoutBlockComments(source).split('\n')
  const codeBlock = codeBlockLines(lines)
  return lines.flatMap((rawLine, index) => {
    if (codeBlock.has(index)) return []
    // A trailing `// …` comment; `https://` has no space before it.
    const line = rawLine.replace(/\s\/\/\s.*$/, '')
    const trimmed = line.trim()
    if (/^(\/\/|\*|\/\*|\{\/\*|import\b)/.test(trimmed)) return []
    if (/\blogger\./.test(trimmed)) return []
    if (mode !== 'client' && /new Error\(/.test(trimmed)) return []
    const previous = lines.slice(Math.max(0, index - 3), index)
    // A server log line (`logger.warn({ message: '…' })`) is for operators.
    if (/^message:/.test(trimmed) && previous.some((l) => /\blogger\./.test(l)))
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
          .filter(
            (text) =>
              !isObjectEntry(text) &&
              !isCodeShaped(text.replace(EXPRESSION, '_').trim())
          )
      : []
    // `Reposted by{' '}`: the words, with the expressions beside them as `_`.
    const words = trimmed.replace(EXPRESSION, ' _ ').trim()
    // `Repost a post to share it with <strong>…</strong>`: the words before
    // the line's first tag.
    const beforeTag = words.includes('<')
      ? words.slice(0, words.indexOf('<')).trim()
      : ''
    const textLine = jsx
      ? [words, beforeTag].filter(
          (text) => text && !isObjectEntry(trimmed) && isTextLine(text)
        )
      : []
    const nouns = nounsOf(lines, index)
      .map(wordsOf)
      .filter((text) => text)
    return [
      ...[...literals, ...inline, ...textLine].map(wordsOf).filter(isCopy),
      ...nouns
    ].map((text) => ({ file, line: index + 1, text }))
  })
}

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

// Letters bound each word, not `\b`: an expression stands in as `_`, a word
// character, so `boost${n === 1 ? '' : 's'}` reads `boost_`.
const BANNED = {
  repost:
    /(?<![A-Za-z])(un)?(boost(s|ed|ing)?|reblog(s|ged|bed|bing)?)(?![A-Za-z])/i,
  server: /(?<![A-Za-z])instances?(?![A-Za-z])/i,
  posts: /(?<![A-Za-z])statuses(?![A-Za-z])/i,
  profile: /(?<![A-Za-z])actors?(?![A-Za-z])/i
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

  it('keeps lowercase nouns a count, a ternary or a label shows', () => {
    expect(
      textsOf(
        [
          "  noun: boosts === 1 ? 'boost' : 'boosts',",
          "  title: count === 1 ? 'reblog' : 'reblogs',",
          "const noun = shares === 1 ? 'boost' : 'boosts'",
          'const word =',
          '  count === 1',
          "    ? 'instance'",
          "    : 'instances'",
          "{n} {n === 1 ? 'actor' : 'actors'}",
          "const sharesNoun = pluralNoun(totalShares, 'boost')",
          "const stat = { noun: 'status', label: 'actor' }",
          "  eventLabel: 'boosts',"
        ].join('\n'),
        'lib/components/x.ts'
      )
    ).toEqual([
      'boost',
      'boosts',
      'reblog',
      'reblogs',
      'boost',
      'boosts',
      'instance',
      'instances',
      'actor',
      'actors',
      'boost',
      'status',
      'actor',
      'boosts'
    ])
  })

  it('leaves a capitalised key holding an object alone', () => {
    expect(
      textsOf(
        [
          'const map = {',
          "  Actor: { label: 'Profile' }",
          "  Reblog: { label, href: '/a' },",
          '}',
          'type Shape = {',
          '  Instance: { name: string }',
          '  Actor: { [key: string]: string }',
          '}'
        ].join('\n')
      )
    ).toEqual(['Profile'])
  })

  it('reads a plural pair behind any condition, on one line or wrapped', () => {
    expect(
      textsOf(
        [
          "const one = total === 1 && !hasMore ? 'boost' : 'boosts'",
          "const two = single ? 'reblog' : 'reblogs'",
          "const three = ({ noun: single ? 'actor' : 'actors' })",
          'const four = single',
          "  ? 'status'",
          "  : 'statuses'"
        ].join('\n'),
        'lib/components/x.ts'
      )
    ).toEqual([
      'boost',
      'boosts',
      'reblog',
      'reblogs',
      'actor',
      'actors',
      'status',
      'statuses'
    ])
  })

  it('reads a label before an expression that holds a ternary', () => {
    expect(
      textsOf(
        [
          '<p>',
          "  Boosts: {n > 0 ? n : 'none'}",
          '</p>',
          '<span>Reblogs: {n ? n : 0}</span>'
        ].join('\n')
      )
    ).toEqual(['Boosts: _', 'none', 'Reblogs: _'])
  })

  it('reads a half-renamed count ternary and a suffix plural', () => {
    const texts = textsOf(
      [
        "const a = n === 1 ? 'repost' : 'boosts'",
        'const b =',
        '  total === 1',
        "    ? 'repost'",
        "    : 'reblogs'",
        'const c = `${n} boost${n === 1 ? "" : "s"} today`'
      ].join('\n'),
      'lib/components/x.ts'
    )
    expect(texts).toEqual(
      expect.arrayContaining(['repost', 'boosts', 'reblogs', '_ boost_ today'])
    )
    expect(texts.some((text) => BANNED.repost.test(text))).toBe(true)
    expect(BANNED.repost.test('_ boost_ today')).toBe(true)
  })

  it('leaves snake_case names in copy alone', () => {
    expect(
      textsOf(
        [
          '<Field help="Configured by ACTIVITIES_ALLOW_ACTOR_DOMAINS and cannot be changed here." />',
          '<p>Sorted by statuses_count, newest first</p>'
        ].join('\n')
      ).filter((text) => BANNED.profile.test(text) || BANNED.posts.test(text))
    ).toEqual([])
  })

  it('leaves a ternary between identifiers alone', () => {
    expect(
      textsOf(
        [
          "const action = reblogged ? 'unreblog' : 'reblog'",
          'const wrapped = reblogged',
          "  ? 'unreblog'",
          "  : 'reblog'",
          "  counterType: isPosts ? 'statuses' : 'actors',"
        ].join('\n'),
        'lib/client/x.ts',
        'client'
      )
    ).toEqual([])
  })

  it('reads a label before one expression', () => {
    expect(
      textsOf(
        ['<p>', '  Boosts: {count}', '</p>', '<span>Reblogs: {n}</span>'].join(
          '\n'
        )
      )
    ).toEqual(['Boosts: _', 'Reblogs: _'])
  })

  it('leaves lowercase keys, optional members and comparisons alone', () => {
    expect(
      textsOf(
        [
          "type Props = { kind?: 'actor' | 'status' }",
          "const query = { type: 'reblog', key: 'statuses' }",
          "if (kind === 'actor') return",
          "const value = list ?? 'statuses'"
        ].join('\n'),
        'lib/components/x.ts'
      )
    ).toEqual([])
  })

  it('reads wrapped JSX prose that opens with a keyword', () => {
    expect(
      textsOf(
        [
          '  <p>',
          '    Repost a post to share it',
          '    from your instance with',
          '    if they follow your actor,',
          '    type a name to find an actor or',
          '    case by case, reblogs',
          '    else the statuses stay',
          '  </p>'
        ].join('\n')
      )
    ).toEqual([
      'Repost a post to share it',
      'from your instance with',
      'if they follow your actor,',
      'type a name to find an actor or',
      'case by case, reblogs',
      'else the statuses stay'
    ])
  })

  it('still drops keyword statements and case labels in a component', () => {
    expect(
      textsOf(
        [
          '  if (actor) {',
          '  } else {',
          '  type ActorProps = {',
          "  case 'reblog':",
          '  case Kind.Actor:',
          '  return actor',
          '  export type { Actor }'
        ].join('\n')
      )
    ).toEqual([])
  })

  it('drops wrapped expressions that hold no dotted word any more', () => {
    expect(
      textsOf(
        [
          '  actor ? actor.name : status.text',
          '  error instanceof Error ? error.message : fallback',
          '  span.latitudeDelta * actorFactor,',
          '  viewport.width - size.width - ACTOR_MARGIN',
          '  onActorChanged?.(actor, statuses)',
          '  actorLayer as ReactElement',
          '  Actor: new (options: Record'
        ].join('\n')
      )
    ).toEqual([])
  })

  it('reads a question that follows an expression', () => {
    expect(
      textsOf(
        ['  <p>', '    Want to join {name}? Ask an actor here.', '  </p>'].join(
          '\n'
        )
      )
    ).toEqual(['Want to join _ ? Ask an actor here.'])
  })

  it('reads a prose label line in JSX, not an object key', () => {
    expect(
      textsOf(
        [
          '  <p>',
          '    Note: reposts of private statuses are not shown',
          '  </p>',
          '  const props = {',
          '    statuses: actor.statuses,',
          '    actor: Actor | null',
          "    Reblog: 'reblog',",
          '    Instance: instanceName',
          '  }'
        ].join('\n')
      )
    ).toEqual(['Note: reposts of private statuses are not shown'])
  })

  it('reads JSX prose with e.g. or a domain, dropping only the dotted word', () => {
    expect(
      textsOf(
        [
          '  <p>',
          '    Your actor handle, e.g. you@bsky.social on bsky.social',
          '  </p>'
        ].join('\n')
      )
    ).toEqual(['Your actor handle, on'])
  })

  it('reads a JSX text line that opens with an expression', () => {
    expect(
      textsOf(
        ['  <p>', '    {count} boosts', '    {name}', '  </p>'].join('\n')
      )
    ).toEqual(['_ boosts'])
  })

  it('reads the words before a tag on the same line', () => {
    expect(
      textsOf(
        [
          '  <p>',
          '    Boost a post to share it with <strong>{name}</strong>',
          '  </p>',
          '  const few = statuses.length < limit',
          '  const [actor, setActor] = useState<Actor | null>(null)'
        ].join('\n')
      )
    ).toEqual(['Boost a post to share it with'])
  })

  it('skips the names of multi-line imports, exports and type arguments', () => {
    expect(
      textsOf(
        [
          'import {',
          '  ActorProfile,',
          '  Actor',
          "} from '@/lib/types/domain/actor'",
          'export {',
          '  Actor,',
          '  Status',
          '}',
          'const [actor, setActor] = useState<',
          '  Actor',
          '>(null)',
          'type Lookup = Record<',
          '  string,',
          '  Array<',
          '    Actor',
          '  >',
          '>',
          '<p>Instance rules</p>',
          'export const metadata = {',
          "  title: 'Instance settings'",
          '}'
        ].join('\n')
      )
    ).toEqual(['Instance rules', 'Instance settings'])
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
