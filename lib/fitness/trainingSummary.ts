import type { TrainingTrendDay } from '@/lib/fitness/trainingLoad'

/** The Training page's range switch. */
export const FITNESS_TRAINING_RANGES = ['90d', '6m', '1y'] as const
export type FitnessTrainingRange = (typeof FITNESS_TRAINING_RANGES)[number]
export const DEFAULT_FITNESS_TRAINING_RANGE: FitnessTrainingRange = '6m'

/** The range an address asks for; the default for one there is not. */
export const resolveFitnessTrainingRange = (
  value: string | null
): FitnessTrainingRange =>
  FITNESS_TRAINING_RANGES.find((range) => range === value) ??
  DEFAULT_FITNESS_TRAINING_RANGE

/** Days each range shows, today included: 13, 26 and 52 whole weeks. */
export const FITNESS_TRAINING_RANGE_DAYS: Record<FitnessTrainingRange, number> =
  {
    '90d': 91,
    '6m': 182,
    '1y': 364
  }

/** The groups the weekly volume stacks, in stacking order from the bottom. */
export const TRAINING_SPORT_GROUPS = ['ride', 'run', 'walk', 'other'] as const
export type TrainingSportGroup = (typeof TRAINING_SPORT_GROUPS)[number]

export interface TrainingWeek {
  /** The Monday the week starts on, `YYYY-MM-DD`, in the viewer's zone. */
  weekStart: string
  /** Moving time per sport group, in seconds; a group with none is absent. */
  seconds: Partial<Record<TrainingSportGroup, number>>
}

/** What `GET /api/v1/fitness/training` returns. */
export interface FitnessTrainingSummary {
  range: FitnessTrainingRange
  /** First and last day shown, `YYYY-MM-DD`, the last being today. */
  from: string
  to: string
  /** Load, fitness, fatigue and form for every day from `from` to `to`. */
  days: TrainingTrendDay[]
  /** Today's figures, or null when no activity has ever had a load. */
  current: { fitness: number; fatigue: number; form: number } | null
  /** Since Monday: the load and the moving time of every activity. */
  thisWeek: { load: number; seconds: number }
  /** Every week the range touches, oldest first. */
  weeks: TrainingWeek[]
  /** Activities in the range that add no load. */
  activitiesWithoutLoad: number
  /**
   * Whether an FTP or a max heart rate is set, now or in the history. Without
   * one no activity can be scored.
   */
  hasThresholds: boolean
}

export type TrainingFormBand =
  'fresh' | 'neutral' | 'productive' | 'overreaching'

/**
 * How form reads: above 5 fresh, down to -10 neutral, down to -30 productive
 * training, and below that overreaching.
 */
export const trainingFormBand = (form: number): TrainingFormBand =>
  form > 5
    ? 'fresh'
    : form >= -10
      ? 'neutral'
      : form >= -30
        ? 'productive'
        : 'overreaching'
