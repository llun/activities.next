import fs from 'fs'
import path from 'path'

// Two colour names that read right in the source and fail contrast on screen.
//
// `text-destructive` resolves to the destructive FILL, which is #7F1D1D in
// dark mode: about 1.8:1 on the dark card. Labels name `text-destructive-text`.
//
// `bg-primary` / `bg-destructive` are the brand fills, which white text only
// reaches 3.52:1 / 3.76:1 on. A solid fill that carries text (the line also
// sets `text-primary-foreground`) is `bg-primary-fill` / `bg-destructive-fill`.
// Tints (`bg-primary/10`), fills without text (a dot, a switch track) and
// `dark:bg-destructive` (#7F1D1D, 9:1 with white) are untouched. The scan is
// line based: a class string split across lines, an inline style or a hex
// value is not seen. See "Text on a fill" in docs/architecture.md.
const BARE_DESTRUCTIVE_TEXT = /(?<![\w-])text-destructive(?![\w-])/
// `dark:bg-destructive` is #7F1D1D (9:1 with white) and may carry text; the
// dark `--primary` is the same brand orange as the light one, so
// `dark:bg-primary` is held to the rule like the bare class.
const SOLID_BRAND_FILL =
  /(?<![\w-]|dark:(?=bg-destructive))bg-(primary|destructive)(?![\w/-])/
const TEXT_ON_FILL =
  /text-(primary-foreground|destructive-foreground|white)(?![\w-])/

const SOURCE_ROOTS = ['app', 'lib']

const collectSourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectSourceFiles(entryPath)
    if (!/\.tsx?$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return [entryPath]
  })

const files = SOURCE_ROOTS.flatMap((root) =>
  collectSourceFiles(path.join(process.cwd(), root))
)

const offendingLines = (match: (line: string) => boolean): string[] =>
  files.flatMap((file) =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        match(line)
          ? [`${path.relative(process.cwd(), file)}:${index + 1}`]
          : []
      )
  )

describe('colour token usage', () => {
  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('names text-destructive-text for red text, never text-destructive', () => {
    expect(offendingLines((line) => BARE_DESTRUCTIVE_TEXT.test(line))).toEqual(
      []
    )
  })

  it('puts text on bg-primary-fill or bg-destructive-fill, never the brand fill', () => {
    expect(
      offendingLines(
        (line) => SOLID_BRAND_FILL.test(line) && TEXT_ON_FILL.test(line)
      )
    ).toEqual([])
  })
})
