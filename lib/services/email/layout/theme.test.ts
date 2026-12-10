import fs from 'node:fs'
import path from 'node:path'

import {
  BORDER,
  BUTTON_BACKGROUND,
  BUTTON_EDGE,
  INSET_BACKGROUND,
  TEXT,
  TEXT_LINK,
  TEXT_MUTED
} from './theme'

// Email can't read CSS variables, so the theme pins hex copies of the app's
// light tokens. This keeps each copy in step with app/globals.css.
const lightTokens = (): Map<string, string> => {
  const css = fs
    .readFileSync(path.join(process.cwd(), 'app', 'globals.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  return new Map(
    [...root.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
      name,
      value.trim()
    ])
  )
}

const hslToRgb = (value: string): number[] => {
  const match = /^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/.exec(value)
  if (!match) throw new Error(`Not an hsl() token: ${value}`)
  const [h, s, l] = match.slice(1).map(Number)
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    return 255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return [channel(0), channel(8), channel(4)]
}

const hexToRgb = (hex: string): number[] =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

describe('email theme', () => {
  const tokens = lightTokens()

  it.each([
    ['BUTTON_BACKGROUND', BUTTON_BACKGROUND, '--primary'],
    ['BUTTON_EDGE', BUTTON_EDGE, '--primary-edge'],
    ['TEXT_LINK', TEXT_LINK, '--primary-text'],
    ['TEXT_MUTED', TEXT_MUTED, '--muted-foreground'],
    ['TEXT', TEXT, '--foreground'],
    ['INSET_BACKGROUND', INSET_BACKGROUND, '--muted'],
    ['BORDER', BORDER, '--border']
  ])('%s (%s) matches the app token %s', (_name, hex, token) => {
    const value = tokens.get(token)
    expect(value).toBeDefined()
    const expected = hslToRgb(value as string)
    // Within one step per channel: the hex is the rounded hsl() value.
    hexToRgb(hex).forEach((channel, i) =>
      expect(Math.abs(channel - expected[i])).toBeLessThanOrEqual(1)
    )
  })
})
