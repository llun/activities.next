import fs from 'fs'
import path from 'path'

// Overlays open with a fade and a few pixels of travel, never a scale (see
// **Motion** in docs/architecture.md): scaling blurs the square 1px borders.
// tw-animate-css's `zoom-in-*` / `zoom-out-*` come with every shadcn component
// that is copied in, so this fails on one. `cursor-zoom-in` is a pointer shape.
const SOURCE_ROOTS = ['app', 'lib']
const ZOOM_CLASS = /(?<![\w-])-?zoom-(?:in|out)(?!\w)[^\s'"`]*/g

const collectFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectFiles(entryPath)
    if (!/\.(?:tsx?|css)$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return [entryPath]
  })

const zoomClasses = (source: string) =>
  source
    .replace(/(^|[\s{])\/\*[\s\S]*?\*\//g, '$1')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .match(ZOOM_CLASS) ?? []

describe('Motion scale', () => {
  it('finds a zoom class behind any variant and leaves the cursor alone', () => {
    expect(
      zoomClasses(
        `'data-[state=open]:zoom-in-95 zoom-out -zoom-in-50 max-md:zoom-in-[.98]'`
      )
    ).toEqual(['zoom-in-95', 'zoom-out', '-zoom-in-50', 'zoom-in-[.98]'])
    expect(
      zoomClasses(`'cursor-zoom-in hover:cursor-zoom-out' // zoom-in-95`)
    ).toEqual([])
  })

  it('animates nothing with a zoom', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root))
    )
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((file) =>
      zoomClasses(fs.readFileSync(file, 'utf8')).map(
        (token) => `${path.relative(process.cwd(), file)} ${token}`
      )
    )
    expect(offenders).toEqual([])
  })
})
