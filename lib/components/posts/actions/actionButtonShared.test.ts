import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  ACTION_BUTTON_CLASS,
  COMPACT_ACTION_BUTTON_CLASS,
  COMPACT_OVERHANG_CLASS
} from './actionButtonShared'

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

describe('post action touch targets', () => {
  it('grows a post action button to 44px on a touch screen', () => {
    expect(ACTION_BUTTON_CLASS).toContain('pointer-coarse:min-h-11')
    expect(ACTION_BUTTON_CLASS).toContain('pointer-coarse:min-w-11')
  })

  it('lets a compact button reach past its 24px row, lifted over the body below', () => {
    expect(COMPACT_OVERHANG_CLASS.split(' ')).toEqual(
      expect.arrayContaining(['relative', 'z-[1]', 'pointer-coarse:-my-2.5'])
    )
    expect(COMPACT_ACTION_BUTTON_CLASS).toContain(COMPACT_OVERHANG_CLASS)
    expect(COMPACT_ACTION_BUTTON_CLASS).toContain('min-h-6')
  })

  it('lifts the compact buttons, never their part header row', () => {
    // A z-index on the row makes it a stacking context, which traps the row's
    // edit history panel under the next part's header.
    const item = source('../combined-post-list-item.tsx')
    const row = item.match(/className="(relative flex min-h-6[^"]*)"/)
    expect(row?.[1]).toBeDefined()
    expect(row?.[1]).not.toMatch(/(^|\s)z-/)
    expect(item).toContain(
      "triggerClassName={cn('size-6', COMPACT_OVERHANG_CLASS)}"
    )
  })

  it('grows the post menu trigger to 44px on a touch screen', () => {
    expect(source('./post-menu.tsx')).toContain('pointer-coarse:size-11')
  })
})
