/** @vitest-size medium */
import { contrastRatio } from '@/lib/testing/contrast'
import {
  type ThemeName,
  classColour,
  colourToHex,
  themeColour
} from '@/lib/testing/themeColour'

import {
  AXIS_TEXT,
  FITNESS_AREA,
  FORM_BAND_FILL,
  FORM_BAND_SWATCH,
  SPORT_FILL,
  SPORT_SWATCH,
  TREND_MARKS
} from './TrainingCharts'

// WCAG 2.1 SC 1.4.11, graphical objects.
const MINIMUM = 3
const THEMES: ThemeName[] = ['light', 'dark']

const MARKS = [
  ['fitness line', TREND_MARKS.fitness.mark, TREND_MARKS.fitness.swatch],
  ['fatigue line', TREND_MARKS.fatigue.mark, TREND_MARKS.fatigue.swatch],
  ['daily load bar', TREND_MARKS.load.mark, TREND_MARKS.load.swatch],
  ...Object.entries(FORM_BAND_FILL).map(([band, fill]) => [
    `${band} form bar`,
    fill,
    FORM_BAND_SWATCH[band as keyof typeof FORM_BAND_SWATCH]
  ]),
  ...Object.entries(SPORT_FILL).map(([sport, fill]) => [
    `${sport} volume bar`,
    fill,
    SPORT_SWATCH[sport as keyof typeof SPORT_SWATCH]
  ])
].map(([name, mark, swatch]) => ({ name, mark, swatch }))

const prefixOf = (mark: string) =>
  mark.startsWith('stroke-') ? 'stroke' : 'fill'

describe.each(THEMES)('training chart colours in %s mode', (theme) => {
  // The charts sit in a `Frame`, whose surface is the page background.
  const frame = colourToHex(themeColour('background', theme))
  // The fitness area lies over the plot, the daily bars included.
  const area = classColour(FITNESS_AREA, 'fill', theme, frame)

  it.each(MARKS)('draws the $name at 3:1 or more', ({ mark, swatch }) => {
    const colour = classColour(mark, prefixOf(mark), theme, frame)
    expect(contrastRatio(colour, frame)).toBeGreaterThanOrEqual(MINIMUM)
    expect(classColour(swatch, 'bg', theme, frame)).toBe(colour)
  })

  it.each(['fitness', 'fatigue'] as const)(
    'keeps the %s line at 3:1 where it crosses the fitness area',
    (line) => {
      expect(
        contrastRatio(
          classColour(TREND_MARKS[line].mark, 'stroke', theme),
          area
        )
      ).toBeGreaterThanOrEqual(MINIMUM)
    }
  )

  it('keeps the daily bars at 3:1 under the fitness area', () => {
    const bar = classColour(TREND_MARKS.load.mark, 'fill', theme)
    expect(
      contrastRatio(classColour(FITNESS_AREA, 'fill', theme, bar), area)
    ).toBeGreaterThanOrEqual(MINIMUM)
  })

  it('writes the axis labels at 4.5:1 or more', () => {
    expect(
      contrastRatio(classColour(AXIS_TEXT, 'fill', theme), frame)
    ).toBeGreaterThanOrEqual(4.5)
  })

  it.each([
    ['form bands', FORM_BAND_FILL],
    ['sports', SPORT_FILL]
  ])('gives each of the %s its own colour', (_name, fills) => {
    const colours = Object.values(fills).map((fill) =>
      classColour(fill, 'fill', theme)
    )
    expect(new Set(colours).size).toBe(colours.length)
  })
})
