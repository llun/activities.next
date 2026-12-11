import fs from 'fs'
import path from 'path'

// The radius scale has two steps (see **Radii** in docs/architecture.md):
// `--radius` (0) for panels and `--radius-ctl` (2px) for controls, which the
// `rounded-sm`/`rounded-md` and `rounded-lg`…`rounded-4xl` classes resolve
// to, plus `rounded-full` for shapes that are round by nature. Tailwind's
// bare `rounded` (4px), `rounded-xs` (2px but not tied to the token) and
// arbitrary pixel radii sit outside that scale, and so do literal radii in
// stylesheets. They render as soft corners that no longer match the square
// Edged look and nothing else catches them.
const SOURCE_ROOTS = ['app', 'lib']

const collectFiles = (directory: string, pattern: RegExp): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectFiles(entryPath, pattern)
    if (!pattern.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return [entryPath]
  })

// A quoted string on one line, or a template literal over several lines,
// whose words all look like utility classes. Template-literal `${…}` holes
// are dropped first, so the static classes around them are still checked.
const STRING_LITERAL = /(['"`])([^'"`\n]*)\1/g
const MULTILINE_TEMPLATE = /`([^`]*\n[^`]*)`/g
const TEMPLATE_HOLE = /\$\{[^}]*\}/g
const CLASS_TOKEN = /^[!-]?[a-z0-9:[\]()/._%&>*=+-]+!?$/
// Every side and corner form: rounded, rounded-t, rounded-tl, rounded-ss, …
const SIDE = '(?:-(?:[trblse]|[tb][lr]|[se][se]))?'
const BARE_OR_XS = new RegExp(`^rounded${SIDE}(?:-xs)?$`)
const ARBITRARY = new RegExp(
  `^rounded${SIDE}-\\[(\\d+(?:\\.\\d+)?)(px|rem|em)\\]$`
)
// 1px switch thumbs and the 2px tooltip arrow are the only arbitrary radii.
const isOffScaleRadius = (token: string) => {
  // `!rounded` / `rounded!` mark the class important; the radius is the same.
  const utility = (token.split(':').pop() ?? token).replace(/^!|!$/g, '')
  if (BARE_OR_XS.test(utility)) return true
  const arbitrary = ARBITRARY.exec(utility)
  if (!arbitrary) return false
  const px = Number(arbitrary[1]) * (arbitrary[2] === 'px' ? 1 : 16)
  return px > 2
}

// A stylesheet radius is 0, a full round, `inherit`, a radius token (or an
// alias such as `--radius-sm`, with a fallback of 2px at most), or a ring drawn
// outside an element: its token plus the ring's offset, so the corners stay
// concentric (`calc(var(--cell-radius) + 3px)` for a ring at `inset: -3px`).
const CSS_RADIUS = /border(?:-[a-z]+)*-radius:\s*([^;}]+)[;}]/g
const TOKEN =
  'var\\(--(?:radius(?:-[a-z0-9]+)?|cell-radius)(?:,\\s*(?:0|[01](?:\\.\\d+)?px|2px))?\\)'
const ALLOWED_CSS_RADIUS = new RegExp(
  `^(?:0|0px|9999px|inherit|${TOKEN}|calc\\(${TOKEN} \\+ \\d+px\\))(?: !important)?$`
)
const isAllowedCssRadius = (value: string) =>
  ALLOWED_CSS_RADIUS.test(value.trim())

const relative = (file: string) => path.relative(process.cwd(), file)

describe('Radius scale', () => {
  it('uses only the two radius tokens and rounded-full in class names', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root), /\.tsx?$/)
    )
    expect(files.length).toBeGreaterThan(100)
    const offRadii = (body: string) => {
      const tokens = body.replace(TEMPLATE_HOLE, ' ').trim().split(/\s+/)
      // A lone word is a class only when it is a radius utility
      // (`cn('rounded', …)`); other single words are ordinary strings.
      const looksLikeClasses =
        tokens.length > 1 || /^[!a-z:-]*rounded/.test(tokens[0])
      if (!looksLikeClasses || !tokens.every((t) => CLASS_TOKEN.test(t)))
        return []
      return tokens.filter(isOffScaleRadius)
    }
    const offenders = files.flatMap((file) => {
      const source = fs.readFileSync(file, 'utf8')
      const lineOf = (index: number) =>
        source.slice(0, index).split('\n').length
      return [
        ...source
          .split('\n')
          .flatMap((line, index) =>
            [
              ...line.replace(TEMPLATE_HOLE, ' ').matchAll(STRING_LITERAL)
            ].flatMap(([, , body]) =>
              offRadii(body).map((t) => `${relative(file)}:${index + 1} ${t}`)
            )
          ),
        ...[...source.matchAll(MULTILINE_TEMPLATE)].flatMap((match) =>
          offRadii(match[1]).map(
            (t) => `${relative(file)}:${lineOf(match.index)} ${t}`
          )
        )
      ]
    })
    expect(offenders).toEqual([])
  })

  it('keeps literal radii out of stylesheets', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root), /\.css$/)
    )
    expect(files.length).toBeGreaterThan(1)
    const offenders = files.flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(CSS_RADIUS)]
        .filter(([, value]) => !isAllowedCssRadius(value))
        .map(([declaration]) => `${relative(file)} ${declaration}`)
    )
    expect(offenders).toEqual([])
  })
})
