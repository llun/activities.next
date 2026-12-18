import { z } from 'zod'

import type { PastFitnessThresholdsError } from '@/lib/database/domains/fitnessTrainingLoad/types'
import {
  FUNCTIONAL_THRESHOLD_POWER_RANGE,
  MAX_HEART_RATE_RANGE,
  RESTING_HEART_RATE_RANGE
} from '@/lib/fitness/trainingZones'

const zoneInput = (
  name: string,
  unit: string,
  range: { min: number; max: number }
) =>
  z
    .number()
    .int(`${name} must be a whole number`)
    .min(range.min, `${name} must be ${range.min}–${range.max} ${unit}`)
    .max(range.max, `${name} must be ${range.min}–${range.max} ${unit}`)
    .nullable()

/**
 * A past value from Zones → History: when it starts (epoch ms, the start of
 * the day the athlete picked in their own time zone; 0 for "before every
 * dated value") and the three thresholds, at least one of them set.
 */
export const PastFitnessThresholdsRequest = z
  .object({
    effectiveFrom: z.number().int().min(0),
    functionalThresholdPower: zoneInput(
      'Functional threshold power',
      'W',
      FUNCTIONAL_THRESHOLD_POWER_RANGE
    ),
    maxHeartRate: zoneInput('Max heart rate', 'bpm', MAX_HEART_RATE_RANGE),
    restingHeartRate: zoneInput(
      'Resting heart rate',
      'bpm',
      RESTING_HEART_RATE_RANGE
    )
  })
  .strict()
  .refine(
    ({ functionalThresholdPower, maxHeartRate, restingHeartRate }) =>
      functionalThresholdPower !== null ||
      maxHeartRate !== null ||
      restingHeartRate !== null,
    { message: 'Set at least one value' }
  )
  .refine(
    ({ maxHeartRate, restingHeartRate }) =>
      maxHeartRate === null ||
      restingHeartRate === null ||
      restingHeartRate < maxHeartRate,
    {
      message: 'Resting heart rate must be below max heart rate',
      path: ['restingHeartRate']
    }
  )

export const PAST_FITNESS_THRESHOLDS_ERROR_MESSAGES: Record<
  Exclude<PastFitnessThresholdsError, 'not_found'>,
  string
> = {
  in_use: 'The values in use now change when you save your zones, not here.',
  not_before_current:
    'A past value must start before the date the values in use now apply from.',
  date_taken: 'Another value already starts on that date.'
}
