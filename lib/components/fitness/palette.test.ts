/** @vitest-size medium */
import { contrastRatio } from '@/lib/testing/contrast'
import {
  classColour,
  colourToHex,
  themeColour
} from '@/lib/testing/themeColour'

import { COMPARE_FILE_COLOURS } from './palette'

describe('COMPARE_FILE_COLOURS', () => {
  it('reads Tailwind colours correctly', () => {
    expect(colourToHex(themeColour('white', 'light'))).toBe('#ffffff')
    expect(
      contrastRatio(colourToHex(themeColour('black', 'light')), '#ffffff')
    ).toBe(21)
  })

  it.each(
    COMPARE_FILE_COLOURS.flatMap((colour, index) =>
      (['light', 'dark'] as const).map((theme) => ({
        letter: String.fromCharCode(65 + index),
        theme,
        colour
      }))
    )
  )(
    'gives tile $letter a letter that clears 4.5:1 in $theme mode',
    ({ colour, theme }) => {
      const ratio = contrastRatio(
        classColour(colour.letter, 'text', theme),
        classColour(colour.bg, 'bg', theme)
      )
      expect(ratio).toBeGreaterThanOrEqual(4.5)
    }
  )
})
