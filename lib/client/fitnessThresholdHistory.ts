import type { TrainingThresholdsEntry } from '@/lib/fitness/trainingLoad'

import { parseApiError } from './http'

/** A past value as Zones → History sends it; null leaves a threshold unset. */
export interface PastFitnessThresholdsInput {
  /** The start of the picked day (epoch ms); 0 for before every dated value. */
  effectiveFrom: number
  functionalThresholdPower: number | null
  maxHeartRate: number | null
  restingHeartRate: number | null
}

const HISTORY_PATH = '/api/v1/fitness/zones/history'

export const getFitnessThresholdHistory = async (): Promise<
  TrainingThresholdsEntry[]
> => {
  const response = await fetch(HISTORY_PATH, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load history.'))
  }
  const body = (await response.json()) as {
    entries?: TrainingThresholdsEntry[]
  }
  if (!Array.isArray(body.entries)) {
    throw new Error('Failed to load history.')
  }
  return body.entries
}

/** Adds a past value, or changes the one with `id`. */
export const saveFitnessThresholdHistoryEntry = async (
  input: PastFitnessThresholdsInput,
  id?: string
): Promise<TrainingThresholdsEntry> => {
  const response = await fetch(
    id ? `${HISTORY_PATH}/${encodeURIComponent(id)}` : HISTORY_PATH,
    {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    }
  )
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to save the value.'))
  }
  return ((await response.json()) as { entry: TrainingThresholdsEntry }).entry
}

export const deleteFitnessThresholdHistoryEntry = async (
  id: string
): Promise<void> => {
  const response = await fetch(`${HISTORY_PATH}/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  })
  if (!response.ok) {
    throw new Error(
      await parseApiError(response, 'Failed to remove the value.')
    )
  }
}
