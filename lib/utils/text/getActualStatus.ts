import type { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'

/**
 * Helper function to get the actual status from a boosted status.
 * Client-safe and free of text-processing or Zod dependencies.
 */
export const getActualStatus = (status: Status) => {
  return getOriginalStatus(status)
}
