import type {
  FitnessRecords,
  FitnessRecordsRange
} from '@/lib/fitness/bestEfforts'

import { parseApiError } from './http'

/** The records over a season, its calendar years read in `timeZone`. */
export const getFitnessRecords = async (
  range: FitnessRecordsRange,
  timeZone: string
): Promise<FitnessRecords> => {
  const params = new URLSearchParams({ range, time_zone: timeZone })
  const response = await fetch(`/api/v1/fitness/records?${params}`, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(await parseApiError(response, 'Failed to load records.'))
  }
  return (await response.json()) as FitnessRecords
}
