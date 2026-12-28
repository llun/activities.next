// Fixed data colours for the fitness charts. These encode which series a line,
// crosshair dot or legend chip belongs to, so they keep their hue in light and
// dark and deliberately do not come from the theme tokens (a theme token says
// "error" or "success", never "this is the heart-rate line"). The surface-kit
// guard (`lib/components/surface/surfaceKitUsage.test.ts`) skips exactly this
// file; any other raw palette colour in the app is a failure.
//
// Each series is a 500/600 step in light mode and a step lighter in dark mode,
// so every line clears 3:1 against the chart background in both themes (WCAG
// 2.1 SC 1.4.11); the hue, which is what says which series a line is, stays the
// same.

export type AnalysisSeriesKey =
  | 'elevation'
  | 'speed'
  | 'power'
  | 'heart-rate'
  | 'cadence'
  | 'temperature'
  | 'grade'

export interface AnalysisSeriesColour {
  /** The line, as an SVG `stroke-*` utility. */
  stroke: string
  /** An area under the line, or a bar, as an SVG `fill-*` utility. */
  fill: string
  /** The hover dot, the legend swatch and an HTML bar. */
  dot: string
  /** A selected picker chip's and the combined legend's border. */
  chipBorder: string
}

// One colour per series, used for the line, the hover crosshair and the hover
// dot alike, so a stacked graph is identifiable by its own colour rather than
// every crosshair sharing the speed chart's blue.
export const ANALYSIS_SERIES_COLOURS: Record<
  AnalysisSeriesKey,
  AnalysisSeriesColour
> = {
  elevation: {
    stroke: 'stroke-slate-500 dark:stroke-slate-400',
    fill: 'fill-slate-500 dark:fill-slate-400',
    dot: 'bg-slate-500 dark:bg-slate-400',
    chipBorder: 'border-slate-500 dark:border-slate-400'
  },
  speed: {
    stroke: 'stroke-sky-600 dark:stroke-sky-500',
    fill: 'fill-sky-600 dark:fill-sky-500',
    dot: 'bg-sky-600 dark:bg-sky-500',
    chipBorder: 'border-sky-600 dark:border-sky-500'
  },
  power: {
    stroke: 'stroke-violet-600 dark:stroke-violet-500',
    fill: 'fill-violet-600 dark:fill-violet-500',
    dot: 'bg-violet-600 dark:bg-violet-500',
    chipBorder: 'border-violet-600 dark:border-violet-500'
  },
  'heart-rate': {
    stroke: 'stroke-rose-600 dark:stroke-rose-500',
    fill: 'fill-rose-600 dark:fill-rose-500',
    dot: 'bg-rose-600 dark:bg-rose-500',
    chipBorder: 'border-rose-600 dark:border-rose-500'
  },
  cadence: {
    stroke: 'stroke-emerald-600 dark:stroke-emerald-500',
    fill: 'fill-emerald-600 dark:fill-emerald-500',
    dot: 'bg-emerald-600 dark:bg-emerald-500',
    chipBorder: 'border-emerald-600 dark:border-emerald-500'
  },
  temperature: {
    stroke: 'stroke-amber-600 dark:stroke-amber-500',
    fill: 'fill-amber-600 dark:fill-amber-500',
    dot: 'bg-amber-600 dark:bg-amber-500',
    chipBorder: 'border-amber-600 dark:border-amber-500'
  },
  grade: {
    stroke: 'stroke-indigo-600 dark:stroke-indigo-400',
    fill: 'fill-indigo-600 dark:fill-indigo-400',
    dot: 'bg-indigo-600 dark:bg-indigo-400',
    chipBorder: 'border-indigo-600 dark:border-indigo-400'
  }
}

/** The chart colour when a chart is drawn without a series of its own. */
export const DEFAULT_ANALYSIS_SERIES_COLOUR = ANALYSIS_SERIES_COLOURS.speed

/**
 * One colour per file on the Compare page (A, B, C, D), so a file reads the
 * same in every chart row, the summary table, the power curve and the zone
 * bars. Each chart row is one metric, named in its label, so these never need
 * to say which metric a line is. Picked apart from each other in hue (orange,
 * blue, violet, green) and a step lighter in dark mode, where the 600 steps
 * lose contrast on the near-black page.
 */
export interface CompareFileColour {
  /** The line, as an SVG `stroke-*` utility. */
  stroke: string
  /** A swatch, a letter tile or an HTML bar. */
  bg: string
  /** The swatch's outline in a legend chip. */
  border: string
  /**
   * The letter on a `bg` tile, at least 4.5:1 against it in each theme
   * (`palette.test.ts` checks): near-black on the lighter fills, white only
   * where the fill is dark enough for it.
   */
  letter: string
}

export const COMPARE_FILE_COLOURS: readonly CompareFileColour[] = [
  {
    stroke: 'stroke-orange-600 dark:stroke-orange-400',
    bg: 'bg-orange-600 dark:bg-orange-400',
    border: 'border-orange-600 dark:border-orange-400',
    letter: 'text-neutral-950'
  },
  {
    stroke: 'stroke-sky-600 dark:stroke-sky-400',
    bg: 'bg-sky-600 dark:bg-sky-400',
    border: 'border-sky-600 dark:border-sky-400',
    letter: 'text-neutral-950'
  },
  {
    stroke: 'stroke-violet-600 dark:stroke-violet-400',
    bg: 'bg-violet-600 dark:bg-violet-400',
    border: 'border-violet-600 dark:border-violet-400',
    letter: 'text-white dark:text-neutral-950'
  },
  {
    stroke: 'stroke-emerald-600 dark:stroke-emerald-400',
    bg: 'bg-emerald-600 dark:bg-emerald-400',
    border: 'border-emerald-600 dark:border-emerald-400',
    letter: 'text-neutral-950'
  }
]

/**
 * The Training charts' series that no brand or status colour stands for:
 * fatigue is the violet line beside the orange fitness one, a day's load is a
 * neutral bar behind both, and walks are the blue between the orange rides and
 * the green runs. Each clears 3:1 against the chart background in both themes
 * (`TrainingCharts.contrast.test.ts` works it out).
 */
export const TRAINING_COLOURS = {
  fatigue: {
    stroke: 'stroke-violet-600 dark:stroke-violet-400',
    bg: 'bg-violet-600 dark:bg-violet-400'
  },
  load: { fill: 'fill-neutral-500', bg: 'bg-neutral-500' },
  walk: {
    fill: 'fill-sky-600 dark:fill-sky-400',
    bg: 'bg-sky-600 dark:bg-sky-400'
  }
}
