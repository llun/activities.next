import fs from 'fs'
import path from 'path'

import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

// The root layout's Skip to content link jumps to #main-content on every page,
// so every <main> the app renders must carry that id. None carries a permanent
// tabIndex={-1}: the link makes the main focusable only while it holds focus,
// since a focusable main takes focus on any click and the keyboard then stops
// scrolling the panes inside it. `global-error.tsx` replaces the root layout with its own
// <html>, so it has no skip link to serve.
const EXEMPT = new Set(['app/global-error.tsx'])

const collect = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collect(entryPath)
    if (!/\.tsx$/.test(entry.name) || /\.test\.tsx$/.test(entry.name)) return []
    return [entryPath]
  })

const files = ['app', 'lib'].flatMap((root) =>
  collect(path.join(process.cwd(), root))
)

// The opening tag of each JSX <main>, up to its first `>`, with comments (which
// mention `<main>` in prose) stripped first.
const mainTags = (source: string): string[] =>
  [
    ...source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
      .matchAll(/<main(?=[\s>])[^>]*>/g)
  ].map(([tag]) => tag)

describe('skip link targets', () => {
  it('finds the source files and the shells', () => {
    expect(files.length).toBeGreaterThan(100)
    const withMain = files.filter(
      (file) => mainTags(fs.readFileSync(file, 'utf8')).length
    )
    expect(withMain.length).toBeGreaterThanOrEqual(8)
  })

  it('gives every <main> the skip link target', () => {
    const offenders = files.flatMap((file) => {
      const relative = path.relative(process.cwd(), file)
      if (EXEMPT.has(relative)) return []
      return mainTags(fs.readFileSync(file, 'utf8'))
        .filter(
          (tag) =>
            !tag.includes('id={MAIN_CONTENT_ID}') || tag.includes('tabIndex')
        )
        .map((tag) => `${relative}: ${tag.replace(/\s+/g, ' ')}`)
    })
    expect(offenders).toEqual([])
  })

  it('leaves the (nosidebar) main to its layout', () => {
    // The group layout wraps every page, its not-found included, in the one
    // <main>; a second one in a page would nest landmarks.
    const group = path.join(process.cwd(), 'app/(nosidebar)')
    const nested = files
      .filter(
        (file) =>
          file.startsWith(`${group}${path.sep}`) &&
          file !== path.join(group, 'layout.tsx')
      )
      .filter((file) => mainTags(fs.readFileSync(file, 'utf8')).length)
      .map((file) => path.relative(process.cwd(), file))
    expect(nested).toEqual([])
    expect(
      mainTags(fs.readFileSync(path.join(group, 'layout.tsx'), 'utf8'))
    ).toHaveLength(1)
  })

  it('renders the skip link first in the root layout body', () => {
    const layout = fs.readFileSync(
      path.join(process.cwd(), 'app/layout.tsx'),
      'utf8'
    )
    expect(layout).toMatch(/<body[^>]*>\s*<SkipLink \/>/)
    expect(MAIN_CONTENT_ID).toBe('main-content')
  })
})
