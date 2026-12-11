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

// A quoted string on one line whose words all look like utility classes.
const STRING_LITERAL = /(['"`])([^'"`\n]*)\1/g
const CLASS_TOKEN = /^[!-]?[a-z0-9:[\]()/._%&>*=+-]+$/
// 1px switch thumbs and the 2px tooltip arrow are the only arbitrary radii.
const isOffScaleRadius = (token: string) => {
  const utility = token.split(':').pop() ?? token
  if (utility === 'rounded' || utility === 'rounded-xs') return true
  const arbitrary = /^rounded(?:-[a-z]{1,2})?-\[(\d+(?:\.\d+)?)px\]$/.exec(
    utility
  )
  return arbitrary !== null && Number(arbitrary[1]) > 2
}

// A literal radius in a stylesheet: anything but 0, a token or a full round.
const CSS_RADIUS = /border(?:-[a-z]+)*-radius:\s*([^;]+);/g
const isAllowedCssRadius = (value: string) =>
  /^(0|0px|9999px|50%|inherit)$/.test(value.trim()) ||
  /^(calc\()?var\(--(radius|radius-ctl|cell-radius)/.test(value.trim())

const relative = (file: string) => path.relative(process.cwd(), file)

describe('Radius scale', () => {
  it('uses only the two radius tokens and rounded-full in class names', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root), /\.tsx?$/)
    )
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((file) =>
      fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          [...line.matchAll(STRING_LITERAL)].flatMap(([, , body]) => {
            const tokens = body.trim().split(/\s+/)
            if (tokens.length < 2 || !tokens.every((t) => CLASS_TOKEN.test(t)))
              return []
            return tokens
              .filter(isOffScaleRadius)
              .map((token) => `${relative(file)}:${index + 1} ${token}`)
          })
        )
    )
    expect(offenders).toEqual([])
  })

  it('keeps literal radii out of stylesheets', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root), /\.css$/)
    )
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(CSS_RADIUS)]
        .filter(([, value]) => !isAllowedCssRadius(value))
        .map(([declaration]) => `${relative(file)} ${declaration}`)
    )
    expect(offenders).toEqual([])
  })
})
