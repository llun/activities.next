import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'

/**
 * Whether a job that failed its last attempt is dropped instead of
 * dead-lettered: a delivery whose remote server stayed unreachable or kept
 * answering with a salvageable status (5xx, 408, 429, a TLS failure).
 * Replaying it by hand would not help, and the inbox's failure record
 * (`delivery_inbox_failures`) already marks a server that keeps failing
 * unavailable, so later deliveries skip it without queueing retries. A 401 is
 * not dropped: DeliverActivityJob records no inbox failure for it (it may be
 * our signature), so the dead letter is its only trace.
 */
export const isDroppedTerminalFailure = (
  jobName: unknown,
  error: unknown
): boolean =>
  jobName === DELIVER_ACTIVITY_JOB_NAME &&
  error instanceof Error &&
  error.name === 'SalvageableDeliveryError' &&
  droppedFailureStatusCode(error) !== 401

/** The HTTP status a dropped delivery last got, for the log line. */
export const droppedFailureStatusCode = (
  error: unknown
): number | undefined => {
  if (typeof error !== 'object' || error === null) return undefined
  const statusCode = (error as { statusCode?: unknown }).statusCode
  return typeof statusCode === 'number' ? statusCode : undefined
}
