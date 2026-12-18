import type {
  FitnessTrainingRange,
  FitnessTrainingSummary
} from '@/lib/fitness/trainingSummary'

import { parseApiError } from './http'

export const getFitnessTraining = async (
  range: FitnessTrainingRange,
  timeZone: string
): Promise<FitnessTrainingSummary> => {
  const params = new URLSearchParams({ range, time_zone: timeZone })
  const response = await fetch(`/api/v1/fitness/training?${params}`, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(
      await parseApiError(response, 'Failed to load your training.')
    )
  }
  const body = (await response.json()) as FitnessTrainingSummary
  if (!Array.isArray(body?.days) || !Array.isArray(body?.weeks)) {
    throw new Error('Failed to load your training.')
  }
  return body
}
