import { logger } from '@/lib/utils/logger'
import { SafeRemoteFetchError } from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { BlueskyUnexpectedAnswerError } from './agent'

/** No answer arrived: the connection was reset or refused, or it timed out. */
export const isBlueskyTransportError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'RemoteTransportError' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError')

/**
 * The 502 a route answers when a Bluesky server could not be reached or gave
 * an answer that cannot be read, or null for any other error.
 */
export const blueskyUnreachableFailure = (
  error: unknown
): { status: 502; error: string } | null => {
  if (
    !isBlueskyTransportError(error) &&
    !(error instanceof SafeRemoteFetchError) &&
    !(error instanceof BlueskyUnexpectedAnswerError)
  ) {
    return null
  }
  logger.warn({
    message: 'Could not reach Bluesky for a change',
    err: toLoggableError(error)
  })
  return { status: 502, error: 'Bluesky did not answer. Please try again.' }
}
