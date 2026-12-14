import fs from 'fs'
import path from 'path'

// The browser's own confirm() box ignores the theme, titles itself with the
// page's origin and cannot carry a destructive button. Every question before
// a destructive action is the kit's `ConfirmDialog`
// (`lib/components/ui/confirm-dialog.tsx`). A bare `confirm(` call counts too,
// so a local function that runs a confirmed action takes another name.
const NATIVE_CONFIRM =
  /(?:\b(?:window|globalThis|self)\s*\.\s*|(?<![\w.$]))confirm\s*\(/g

const SOURCE_ROOTS = ['app', 'lib']

const collectSourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectSourceFiles(entryPath)
    if (!/\.tsx?$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    if (entry.name.endsWith('.d.ts')) return []
    return [entryPath]
  })

const stripComments = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

describe('native confirm()', () => {
  it('is never called: destructive actions ask through ConfirmDialog', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectSourceFiles(path.join(process.cwd(), root))
    )
    expect(files.length).toBeGreaterThan(100)

    const offenders = files.flatMap((file) =>
      stripComments(fs.readFileSync(file, 'utf8'))
        .split('\n')
        .flatMap((line, index) =>
          [...line.matchAll(NATIVE_CONFIRM)].map(
            ([match]) =>
              `${path.relative(process.cwd(), file)}:${index + 1} — ${match.trim()}`
          )
        )
    )

    expect(offenders).toEqual([])
  })

  it('matches window.confirm and a bare call, not a method or a longer name', () => {
    const matches = (source: string) => [...source.matchAll(NATIVE_CONFIRM)]
    expect(matches('if (!window.confirm("Sure?")) return')).toHaveLength(1)
    expect(matches('if (!confirm("Sure?")) return')).toHaveLength(1)
    expect(matches('globalThis.confirm("x")')).toHaveLength(1)
    expect(matches('dialog.confirm()')).toHaveLength(0)
    expect(matches('runConfirm()')).toHaveLength(0)
    expect(matches('const confirmed = true')).toHaveLength(0)
  })
})
