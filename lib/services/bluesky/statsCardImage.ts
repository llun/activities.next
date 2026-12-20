import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { type Font, parse } from 'opentype.js'
import sharp from 'sharp'

import {
  STATS_CARD_HEIGHT,
  STATS_CARD_WIDTH,
  StatsCardContent,
  StatsCardFigure,
  buildStatsCardAlt
} from '@/lib/services/bluesky/statsCard'
import {
  STATS_CARD_FONT_DIR,
  STATS_CARD_FONT_SUBSETS,
  STATS_CARD_FONT_WEIGHTS,
  type StatsCardFontWeight,
  statsCardFontFile
} from '@/lib/services/bluesky/statsCardFonts'

/**
 * Draws the stats card (StatsCardContent) as a 1200×675 PNG.
 *
 * The production image has no fonts, so every piece of text is turned into SVG
 * paths here with Inter (SIL OFL, from @fontsource/inter; its Latin, Greek,
 * Cyrillic and Vietnamese subsets, statsCardFonts.ts) before sharp rasterises
 * the SVG. The font files are read from node_modules at run time;
 * next.config.ts's outputFileTracingIncludes carries them into the standalone
 * build, and the Dockerfile fails an image that lacks them.
 */

export { STATS_CARD_HEIGHT, STATS_CARD_WIDTH }

type Weight = StatsCardFontWeight

type FontSet = Record<Weight, Font[]>

let fontsPromise: Promise<FontSet> | null = null

const loadFonts = (): Promise<FontSet> => {
  fontsPromise ??= (async () => {
    const entries = await Promise.all(
      STATS_CARD_FONT_WEIGHTS.map(async (weight) => {
        const fonts = await Promise.all(
          STATS_CARD_FONT_SUBSETS.map(async (subset) => {
            const bytes = await readFile(
              path.join(
                process.cwd(),
                STATS_CARD_FONT_DIR,
                statsCardFontFile(subset, weight)
              )
            )
            return parse(
              bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength
              ) as ArrayBuffer
            )
          })
        )
        return [weight, fonts] as const
      })
    )
    return Object.fromEntries(entries) as FontSet
  })().catch((error: unknown) => {
    // A failed read is tried again with the next card.
    fontsPromise = null
    throw error
  })
  return fontsPromise
}

// The design's colours (app/globals.css, light theme): the brand orange for
// the edge, its text shade for the sport, the foreground and muted text, and a
// hairline.
const COLOURS = {
  background: '#FFFFFF',
  edge: '#E55F06',
  sport: '#B84C05',
  text: '#0A0A0A',
  muted: '#6E6E6E',
  rule: '#E3E3E3'
}

const LEFT = 88
const RIGHT = 1128
const EDGE_WIDTH = 16
const RULE_Y = 247
const FIGURES_BOTTOM = 417
const CELL_PADDING = 30

type Run = { font: Font; text: string }

// Splits `text` into runs of one font each, or null when some character is in
// no subset (the card then never draws a missing-glyph box).
const toRuns = (fonts: Font[], text: string): Run[] | null => {
  const runs: Run[] = []
  for (const character of Array.from(text)) {
    const font = fonts.find((candidate) => candidate.hasChar(character))
    if (!font) return null
    const last = runs.at(-1)
    if (last?.font === font) last.text += character
    else runs.push({ font, text: character })
  }
  return runs
}

interface TextStyle {
  weight: Weight
  size: number
  letterSpacing?: number
}

class TextSetter {
  constructor(private readonly fonts: FontSet) {}

  canDraw(text: string, weight: Weight) {
    return toRuns(this.fonts[weight], text) !== null
  }

  width(text: string, style: TextStyle) {
    const runs = toRuns(this.fonts[style.weight], text) ?? []
    return runs.reduce(
      (total, run) =>
        total +
        run.font.getAdvanceWidth(run.text, style.size, {
          kerning: true,
          letterSpacing: style.letterSpacing
        }),
      0
    )
  }

  // One <path> for `text` with its baseline at `y`.
  draw(text: string, x: number, y: number, style: TextStyle, fill: string) {
    const runs = toRuns(this.fonts[style.weight], text) ?? []
    let data = ''
    let cursor = x
    for (const run of runs) {
      const options = { kerning: true, letterSpacing: style.letterSpacing }
      data += run.font
        .getPath(run.text, cursor, y, style.size, options)
        .toPathData(2)
      cursor += run.font.getAdvanceWidth(run.text, style.size, options)
    }
    return data ? `<path fill="${fill}" d="${data}"/>` : ''
  }

  // `text`, or its longest start that fits in `maxWidth` with an ellipsis
  // (found by halving, so a long line costs a few measurements, not one per
  // character).
  fit(text: string, style: TextStyle, maxWidth: number) {
    if (this.width(text, style) <= maxWidth) return text
    const characters = Array.from(text)
    const cut = (length: number) =>
      `${characters.slice(0, length).join('').trimEnd()}…`
    let low = 0
    let high = characters.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.width(cut(middle), style) <= maxWidth) low = middle
      else high = middle - 1
    }
    return cut(low)
  }
}

const SPORT_STYLE: TextStyle = { weight: 600, size: 30, letterSpacing: 0.06 }
const TITLE_STYLE: TextStyle = { weight: 600, size: 44 }
const LABEL_STYLE: TextStyle = { weight: 400, size: 24, letterSpacing: 0.04 }
const VALUE_SIZE = 78
const UNIT_SIZE = 30
// Before a unit, and after one that another number follows ("1 h  38 m"), so
// the pairs read as two groups.
const UNIT_GAP = 10
const GROUP_GAP = 18
const FOOTER_STYLE: TextStyle = { weight: 400, size: 24 }

const valueStyle = (unit: boolean | undefined, scale: number): TextStyle =>
  unit
    ? { weight: 600, size: UNIT_SIZE * scale }
    : { weight: 700, size: VALUE_SIZE * scale, letterSpacing: -0.02 }

// A figure's value, shrunk as one when it is wider than its cell.
const drawValue = (
  setter: TextSetter,
  parts: StatsCardFigure['parts'],
  x: number,
  maxWidth: number
) => {
  const measure = (scale: number) =>
    parts.reduce(
      (total, part, index) =>
        total +
        setter.width(part.text, valueStyle(part.unit, scale)) +
        (part.unit ? UNIT_GAP * scale : 0) +
        (part.unit && index < parts.length - 1 ? GROUP_GAP * scale : 0),
      0
    )
  const scale = Math.min(1, maxWidth / measure(1))
  let cursor = x
  let svg = ''
  parts.forEach((part, index) => {
    const style = valueStyle(part.unit, scale)
    if (part.unit) cursor += UNIT_GAP * scale
    svg += setter.draw(
      part.text,
      cursor,
      398,
      style,
      part.unit ? COLOURS.muted : COLOURS.text
    )
    cursor += setter.width(part.text, style)
    if (part.unit && index < parts.length - 1) cursor += GROUP_GAP * scale
  })
  return svg
}

/**
 * The card's SVG (text as paths) and the title it shows, or null for none:
 * the first of `content.titles` the font can draw in full (drawn cut with an
 * ellipsis to one line when it is longer).
 */
export const buildStatsCardSvg = async (
  content: StatsCardContent
): Promise<{
  svg: string
  title: string | null
  // The title as drawn, cut to one line.
  drawnTitle: string | null
}> => {
  const setter = new TextSetter(await loadFonts())
  const textWidth = RIGHT - LEFT
  const fullTitle =
    content.titles.find((title) => setter.canDraw(title, TITLE_STYLE.weight)) ??
    null
  const title = fullTitle ? setter.fit(fullTitle, TITLE_STYLE, textWidth) : null
  const sport = setter.canDraw(content.sport.toUpperCase(), SPORT_STYLE.weight)
    ? content.sport.toUpperCase()
    : 'ACTIVITY'

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${STATS_CARD_WIDTH}" height="${STATS_CARD_HEIGHT}" viewBox="0 0 ${STATS_CARD_WIDTH} ${STATS_CARD_HEIGHT}">`
  svg += `<rect width="${STATS_CARD_WIDTH}" height="${STATS_CARD_HEIGHT}" fill="${COLOURS.background}"/>`
  svg += `<rect width="${EDGE_WIDTH}" height="${STATS_CARD_HEIGHT}" fill="${COLOURS.edge}"/>`
  // With no title the sport moves down beside where it would have been, so
  // the block above the figures does not read as missing a line.
  svg += setter.draw(
    sport,
    LEFT,
    title ? 92 : 158,
    title ? SPORT_STYLE : { ...SPORT_STYLE, size: 34 },
    COLOURS.sport
  )
  if (title) svg += setter.draw(title, LEFT, 158, TITLE_STYLE, COLOURS.text)
  svg += `<rect x="${LEFT}" y="${RULE_Y}" width="${textWidth}" height="2" fill="${COLOURS.rule}"/>`

  const cellWidth = textWidth / content.figures.length
  content.figures.forEach((entry, index) => {
    const cellLeft = LEFT + index * cellWidth
    const x = index === 0 ? cellLeft : cellLeft + CELL_PADDING
    if (index > 0) {
      svg += `<rect x="${cellLeft}" y="${RULE_Y + 2}" width="2" height="${
        FIGURES_BOTTOM - RULE_Y - 2
      }" fill="${COLOURS.rule}"/>`
    }
    const right = cellLeft + cellWidth - (index === 0 ? CELL_PADDING : 16)
    const label = setter.fit(entry.label.toUpperCase(), LABEL_STYLE, right - x)
    svg += setter.draw(label, x, 308, LABEL_STYLE, COLOURS.muted)
    svg += drawValue(setter, entry.parts, x, right - x)
  })

  svg += setter.draw(content.date, LEFT, 617, FOOTER_STYLE, COLOURS.muted)
  if (setter.canDraw(content.domain, FOOTER_STYLE.weight)) {
    // Never into the date: a very long domain is cut.
    const domain = setter.fit(
      content.domain,
      FOOTER_STYLE,
      textWidth - setter.width(content.date, FOOTER_STYLE) - 48
    )
    const domainWidth = setter.width(domain, FOOTER_STYLE)
    svg += setter.draw(
      domain,
      RIGHT - domainWidth,
      617,
      FOOTER_STYLE,
      COLOURS.muted
    )
  }
  svg += '</svg>'
  return { svg, title: fullTitle, drawnTitle: title }
}

/** The card as a PNG, with its alt text. */
export const renderStatsCard = async (
  content: StatsCardContent
): Promise<{ png: Buffer; alt: string }> => {
  const { svg, title } = await buildStatsCardSvg(content)
  const png = await sharp(Buffer.from(svg))
    .png({ compressionLevel: 9, palette: true })
    .toBuffer()
  return { png, alt: buildStatsCardAlt(content, title) }
}
