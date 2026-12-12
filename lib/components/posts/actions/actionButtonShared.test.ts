import { describe, expect, it } from 'vitest'

import {
  ACTION_BUTTON_CLASS,
  COMPACT_ACTION_BUTTON_CLASS,
  COMPACT_OVERHANG_CLASS
} from './actionButtonShared'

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
})
