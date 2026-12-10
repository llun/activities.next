import fs from 'fs'
import path from 'path'

import { PUBLIC_COLUMN_WIDTH_CLASS } from './publicColumn'

// A signed-out activity page widens the public shell through a marker the
// page sets and a selector the shell's width class matches. They are two
// separate strings (Tailwind only reads literal class names), so renaming one
// would quietly put activity pages back in the 680px column. This is a text
// scan of the source, with no rendering.

const MARKER = 'data-activity-page'
const read = (file: string) =>
  fs.readFileSync(path.join(__dirname, file), 'utf8')

describe('public column width', () => {
  it('widens on the marker the activity page sets', () => {
    expect(PUBLIC_COLUMN_WIDTH_CLASS).toContain(
      `md:group-has-[[${MARKER}]]/shell:max-w-content`
    )
    expect(read('[actor]/[status]/page.tsx')).toContain(`${MARKER}=""`)
  })

  it.each(['PublicShell.tsx', 'PublicTopBar.tsx', 'PublicFooter.tsx'])(
    '%s uses the shared width',
    (file) => {
      const source = read(file)
      expect(source).toContain('PUBLIC_COLUMN_WIDTH_CLASS')
      expect(source).not.toMatch(/max-w-\[680px\]/)
    }
  )

  it('is inside the shell group the variant names', () => {
    expect(read('PublicShell.tsx')).toContain('group/shell')
  })
})
