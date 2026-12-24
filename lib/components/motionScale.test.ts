import fs from 'fs'
import path from 'path'

// Overlays open with a fade and a few pixels of travel, never a scale (see
// **Motion** in docs/architecture.md): scaling blurs the square 1px borders.
// tw-animate-css's `zoom-in-*` / `zoom-out-*` come with every shadcn component
// that is copied in, so this fails on one. `cursor-zoom-in` is a pointer shape.
const SOURCE_ROOTS = ['app', 'lib']
const ZOOM_CLASS = /(?<![\w-])-?zoom-(?:in|out)(?!\w)[^\s'"`]*/g
// The same scale written with the core utility on an overlay's open or closed
// state. A `scale-*` on hover or press is not an overlay's motion.
const STATE_SCALE_CLASS = /data-\[state=(?:open|closed)\]:-?scale-[^\s'"`]+/g

const collectFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectFiles(entryPath)
    if (!/\.(?:tsx?|css)$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return [entryPath]
  })

const stripComments = (source: string) =>
  source
    .replace(/(^|[\s{])\/\*[\s\S]*?\*\//g, '$1')
    .replace(/(^|\s)\/\/.*$/gm, '$1')

const scaleClasses = (source: string) => [
  ...(stripComments(source).match(ZOOM_CLASS) ?? []),
  ...(stripComments(source).match(STATE_SCALE_CLASS) ?? [])
]

describe('Motion scale', () => {
  it('finds a scale behind any variant and leaves cursors and hovers alone', () => {
    expect(
      scaleClasses(
        `'data-[state=open]:zoom-in-95 zoom-out -zoom-in-50 max-md:data-[state=closed]:scale-95'`
      )
    ).toEqual([
      'zoom-in-95',
      'zoom-out',
      '-zoom-in-50',
      'data-[state=closed]:scale-95'
    ])
    expect(
      scaleClasses(
        `'cursor-zoom-in hover:cursor-zoom-out group-hover:scale-[1.02] data-[state=open]:active:scale-95' // zoom-in-95`
      )
    ).toEqual([])
  })

  it('opens and closes nothing with a scale', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectFiles(path.join(process.cwd(), root))
    )
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((file) =>
      scaleClasses(fs.readFileSync(file, 'utf8')).map(
        (token) => `${path.relative(process.cwd(), file)} ${token}`
      )
    )
    expect(offenders).toEqual([])
  })

  it('swells the liked heart, the one scale, in the agreed time', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'app/globals.css'),
      'utf8'
    )
    expect(css).toMatch(
      /\.like-swell \{\s*animation: like-swell var\(--motion-base\) var\(--ease-enter\);/
    )
    expect(css).toMatch(
      /@keyframes like-swell \{\s*50% \{\s*transform: scale\(1\.18\);/
    )
  })

  it('keeps the agreed times and curves', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'app/globals.css'),
      'utf8'
    )
    const token = (name: string) =>
      new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]
    expect({
      fast: token('motion-fast'),
      base: token('motion-base'),
      slow: token('motion-slow'),
      page: token('motion-page'),
      enter: token('ease-enter'),
      exit: token('ease-exit')
    }).toEqual({
      fast: '100ms',
      base: '150ms',
      slow: '200ms',
      page: '120ms',
      enter: 'cubic-bezier(0.2, 0, 0, 1)',
      exit: 'cubic-bezier(0.4, 0, 1, 1)'
    })
  })
})
