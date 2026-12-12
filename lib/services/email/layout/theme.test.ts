import fs from 'node:fs'
import sharp from 'sharp'

import { NOTIFICATION_TYPE_CONFIG } from '@/app/(timeline)/notifications/notificationConfig'

import {
  BORDER,
  BUTTON_BACKGROUND,
  BUTTON_EDGE,
  CARD_BACKGROUND,
  INSET_BACKGROUND,
  TEXT,
  TEXT_LINK,
  TEXT_MUTED
} from './theme'
import {
  EMAIL_ICON_TONES,
  EMAIL_ICON_TYPES,
  type EmailIconTone,
  type EmailIconType,
  getEmailIconPath
} from './typeIcons'

// Email can't read CSS variables, so the theme pins hex copies of the app's
// light tokens. This keeps each copy in step with app/globals.css.
const lightTokens = (): Map<string, string> => {
  const css = fs
    .readFileSync(
      new URL('../../../../app/globals.css', import.meta.url),
      'utf8'
    )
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
    ['BUTTON_BACKGROUND', BUTTON_BACKGROUND, '--primary-fill'],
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

// The web's Badge tints its tile with the tone at this opacity
// (`bg-<tone>/<n>` in lib/components/ui/badge.tsx).
const badgeOpacity = (tone: EmailIconTone): number => {
  const badge = fs.readFileSync(
    new URL('../../../components/ui/badge.tsx', import.meta.url),
    'utf8'
  )
  const match = new RegExp(`${tone}:\\s*'bg-${tone}/(\\d+)`).exec(badge)
  if (!match) throw new Error(`No light tint for the ${tone} badge`)
  return Number(match[1]) / 100
}

const expectNear = (hex: string, expected: number[]) =>
  hexToRgb(hex).forEach((channel, i) =>
    expect(Math.abs(channel - expected[i])).toBeLessThanOrEqual(1)
  )

describe('email notification type tiles', () => {
  const tokens = lightTokens()
  const tones = Object.keys(EMAIL_ICON_TONES) as EmailIconTone[]
  const types = Object.keys(EMAIL_ICON_TYPES) as EmailIconType[]

  it.each(tones)('%s tile is the web badge tint over the card', (tone) => {
    const base = hslToRgb(tokens.get(`--${tone}`) as string)
    const card = hexToRgb(CARD_BACKGROUND)
    const alpha = badgeOpacity(tone)
    expectNear(
      EMAIL_ICON_TONES[tone].tile,
      base.map((channel, i) => alpha * channel + (1 - alpha) * card[i])
    )
  })

  it.each(tones)('%s glyph is the web badge text colour', (tone) => {
    expectNear(
      EMAIL_ICON_TONES[tone].glyph,
      hslToRgb(tokens.get(`--${tone}-text`) as string)
    )
  })

  it.each(types)('%s uses the web notification tone', (type) => {
    expect(EMAIL_ICON_TYPES[type]).toBe(
      NOTIFICATION_TYPE_CONFIG[type].badgeTone
    )
  })

  const glyphFile = (type: EmailIconType) =>
    new URL(`../../../../public${getEmailIconPath(type)}`, import.meta.url)

  // The glyphs are committed PNGs from generateEmailIcons.ts, so check what
  // is in them: three times the 15px glyph, drawn in the type's glyph colour.
  it.each(types)('%s glyph image is 45px in its tone colour', async (type) => {
    const { data, info } = await sharp(fs.readFileSync(glyphFile(type)))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([45, 45])
    const expected = hexToRgb(EMAIL_ICON_TONES[EMAIL_ICON_TYPES[type]].glyph)
    let opaque = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 255) continue
      opaque += 1
      for (let c = 0; c < 3; c += 1) {
        expect(Math.abs(data[i + c] - expected[c])).toBeLessThanOrEqual(1)
      }
    }
    expect(opaque).toBeGreaterThan(0)
  })

  it('draws a different glyph for every icon the web tells apart', () => {
    const byIcon = new Map<unknown, Buffer>()
    const seen = new Set<string>()
    for (const type of types) {
      const icon = NOTIFICATION_TYPE_CONFIG[type].icon
      const png = fs.readFileSync(glyphFile(type))
      const previous = byIcon.get(icon)
      if (previous) {
        expect(png.equals(previous)).toBe(true)
        continue
      }
      byIcon.set(icon, png)
      const key = png.toString('base64')
      expect(seen.has(key)).toBe(false)
      seen.add(key)
    }
  })
})
