/**
 * The font files the Bluesky stats card draws with (statsCardImage.ts): Inter
 * from @fontsource/inter, read from node_modules at run time. next.config.ts
 * lists the same files in outputFileTracingIncludes, so this module imports
 * nothing.
 */

// Relative to the app's working directory.
export const STATS_CARD_FONT_DIR = 'node_modules/@fontsource/inter/files'
// The SIL Open Font License, which travels with the font.
export const STATS_CARD_FONT_LICENSE = 'node_modules/@fontsource/inter/LICENSE'

// In the order a character is looked up: Latin first.
export const STATS_CARD_FONT_SUBSETS = [
  'latin',
  'latin-ext',
  'vietnamese',
  'greek',
  'greek-ext',
  'cyrillic',
  'cyrillic-ext'
] as const

export const STATS_CARD_FONT_WEIGHTS = [400, 600, 700] as const

export type StatsCardFontWeight = (typeof STATS_CARD_FONT_WEIGHTS)[number]

export const statsCardFontFile = (
  subset: (typeof STATS_CARD_FONT_SUBSETS)[number],
  weight: StatsCardFontWeight
) => `inter-${subset}-${weight}-normal.woff`

export const statsCardFontFiles = (): string[] =>
  STATS_CARD_FONT_WEIGHTS.flatMap((weight) =>
    STATS_CARD_FONT_SUBSETS.map((subset) => statsCardFontFile(subset, weight))
  )
