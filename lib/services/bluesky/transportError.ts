import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/** No answer arrived: the connection was reset or refused, or it timed out. */
export const isBlueskyTransportError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'RemoteTransportError' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError')

// safeRemoteFetch throws a name that did not resolve as a plain error with the
// code `dns.lookup` would give, but without its `syscall`: an error that has one
// is another connection of ours, such as the database's.
const isUnresolvedHostError = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  !('syscall' in error) &&
  (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN')

/**
 * The 502 a route answers when a Bluesky server could not be reached, or null
 * for any other error. An address safeRemoteFetch refuses and an answer that
 * cannot be read stay errors: trying again does not help, and an operator has
 * to see them.
 */
export const blueskyUnreachableFailure = (
  error: unknown
): { status: 502; error: string } | null => {
  if (!isBlueskyTransportError(error) && !isUnresolvedHostError(error)) {
    return null
  }
  logger.warn({
    message: 'Could not reach Bluesky for a change',
    err: toLoggableError(error)
  })
  return { status: 502, error: 'Bluesky did not answer. Please try again.' }
}
