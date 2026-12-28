import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export type ThemeName = 'light' | 'dark'

const require = createRequire(import.meta.url)

// The app's own tokens, then Tailwind's palette (v4 writes it in oklch), both
// read from the source so a check follows a token change or an upgrade.
const GLOBALS_CSS = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8')
const TAILWIND_CSS = readFileSync(
  require.resolve('tailwindcss/theme.css'),
  'utf8'
)

const tokenBlock = (selector: string) => {
  const start = GLOBALS_CSS.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`No ${selector} block in globals.css`)
  return GLOBALS_CSS.slice(start, GLOBALS_CSS.indexOf('\n}', start))
}

const TOKENS: Record<ThemeName, string> = {
  light: tokenBlock(':root'),
  dark: tokenBlock('.dark')
}

const declaration = (css: string, property: string) =>
  new RegExp(`(?:^|\\s)${property}:\\s*([^;]+);`).exec(css)?.[1].trim()

/** A colour name's CSS value in one theme: `muted`, `primary-text`, `sky-600`. */
export const themeColour = (name: string, theme: ThemeName): string => {
  const value =
    declaration(TOKENS[theme], `--${name}`) ??
    declaration(TOKENS.light, `--${name}`) ??
    declaration(TAILWIND_CSS, `--color-${name}`)
  if (!value) throw new Error(`No colour named ${name}`)
  return value
}

const channelsToHex = (channels: number[]) =>
  `#${channels
    .map((channel) =>
      Math.round(Math.min(1, Math.max(0, channel)) * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`

const hslToHex = (hue: number, saturation: number, lightness: number) => {
  const a = saturation * Math.min(lightness, 1 - lightness)
  return channelsToHex(
    [0, 8, 4].map((n) => {
      const k = (n + hue / 30) % 12
      return lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    })
  )
}

// oklch() → sRGB (clipped), the conversion CSS Color 4 defines.
const oklchToHex = (lightness: number, chroma: number, hue: number) => {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return channelsToHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ].map((channel) => {
      const clipped = Math.min(1, Math.max(0, channel))
      return clipped <= 0.0031308
        ? 12.92 * clipped
        : 1.055 * clipped ** (1 / 2.4) - 0.055
    })
  )
}

/** An opaque `#rgb`, `#rrggbb`, `hsl()` or `oklch()` value as `#rrggbb`. */
export const colourToHex = (value: string): string => {
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    return `#${[...value.slice(1)].map((digit) => digit + digit).join('')}`
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) return value
  const hsl = /^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/.exec(value)
  if (hsl) {
    return hslToHex(Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100)
  }
  const oklch = /^oklch\(([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)\)$/.exec(value)
  if (!oklch) throw new Error(`Unexpected colour ${value}`)
  return oklchToHex(
    Number(oklch[1]) / (oklch[2] ? 100 : 1),
    Number(oklch[3]),
    oklch[4] === 'none' ? 0 : Number(oklch[4])
  )
}

/** `hex` at `alpha` painted over `background`, both `#rrggbb`. */
export const paintOver = (hex: string, alpha: number, background: string) =>
  channelsToHex(
    [1, 3, 5].map((start) => {
      const channel = (value: string) =>
        parseInt(value.slice(start, start + 2), 16) / 255
      return alpha * channel(hex) + (1 - alpha) * channel(background)
    })
  )

/**
 * What a colour utility paints in one theme, as `#rrggbb`: the `dark:` class
 * for dark (falling back to the plain one), the plain class for light. A
 * see-through one (`fill-primary/15`) is painted over `background`.
 */
export const classColour = (
  classes: string,
  prefix: 'bg' | 'text' | 'fill' | 'stroke',
  theme: ThemeName,
  background?: string
): string => {
  const names = classes
    .split(/\s+/)
    .filter((token) => token.startsWith(`${prefix}-`))
    .map((token) => token.slice(prefix.length + 1))
  const darkNames = classes
    .split(/\s+/)
    .filter((token) => token.startsWith(`dark:${prefix}-`))
    .map((token) => token.slice(prefix.length + 6))
  const chosen = (theme === 'dark' ? darkNames[0] : undefined) ?? names[0]
  if (!chosen) throw new Error(`No ${prefix}- class in "${classes}"`)
  const [name, percent] = chosen.split('/')
  const hex = colourToHex(themeColour(name, theme))
  if (!percent) return hex
  if (!background) throw new Error(`${chosen} needs the background under it`)
  return paintOver(hex, Number(percent) / 100, background)
}
