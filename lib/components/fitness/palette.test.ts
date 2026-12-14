import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { contrastRatio } from '@/lib/testing/contrast'

import { COMPARE_FILE_COLOURS } from './palette'

// Tailwind's own colour values (v4 writes them in oklch), read from the
// installed theme so the check follows a Tailwind upgrade.
const require = createRequire(import.meta.url)
const THEME_CSS = readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8')

const themeColour = (name: string): string => {
  const match = new RegExp(`--color-${name}:\\s*([^;]+);`).exec(THEME_CSS)
  if (!match) throw new Error(`No --color-${name} in tailwindcss/theme.css`)
  return match[1].trim()
}

// oklch() → #rrggbb (clipped to sRGB), the conversion CSS Color 4 defines.
const toHex = (value: string): string => {
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    return `#${[...value.slice(1)].map((digit) => digit + digit).join('')}`
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) return value
  const match = /^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)\)$/.exec(value)
  if (!match) throw new Error(`Unexpected colour ${value}`)
  const lightness = Number(match[1]) / 100
  const chroma = Number(match[2])
  const hue = match[3] === 'none' ? 0 : (Number(match[3]) * Math.PI) / 180
  const a = chroma * Math.cos(hue)
  const b = chroma * Math.sin(hue)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ]
  return `#${linear
    .map((channel) => {
      const clipped = Math.min(1, Math.max(0, channel))
      const encoded =
        clipped <= 0.0031308
          ? 12.92 * clipped
          : 1.055 * clipped ** (1 / 2.4) - 0.055
      return Math.round(encoded * 255)
        .toString(16)
        .padStart(2, '0')
    })
    .join('')}`
}

// The utility's colour in one theme: `dark:` classes for dark (falling back
// to the plain class), plain ones for light.
const classColour = (
  classes: string,
  prefix: 'bg' | 'text',
  theme: 'light' | 'dark'
): string => {
  const tokens = classes.split(/\s+/)
  const plain = tokens.find((token) => token.startsWith(`${prefix}-`))
  const dark = tokens.find((token) => token.startsWith(`dark:${prefix}-`))
  const chosen = theme === 'dark' && dark ? dark.slice(5) : plain
  if (!chosen) throw new Error(`No ${prefix}- class in "${classes}"`)
  return toHex(themeColour(chosen.slice(prefix.length + 1)))
}

describe('COMPARE_FILE_COLOURS', () => {
  it('reads Tailwind colours correctly', () => {
    expect(toHex(themeColour('white'))).toBe('#ffffff')
    expect(contrastRatio(toHex(themeColour('black')), '#ffffff')).toBe(21)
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
