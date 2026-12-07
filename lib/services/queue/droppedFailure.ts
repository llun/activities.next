import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { SalvageableDeliveryError } from '@/lib/services/federation/deliveryError'

/**
 * Whether a job that failed its last attempt is dropped instead of
 * dead-lettered: a delivery whose remote server stayed unreachable or kept
 * answering 5xx. Replaying it by hand would not help, and the inbox's failure
 * record (`delivery_inbox_failures`) already marks a server that keeps failing
 * unavailable, so later deliveries skip it without queueing retries.
 */
export const isDroppedTerminalFailure = (
  jobName: unknown,
  error: unknown
): boolean =>
  jobName === DELIVER_ACTIVITY_JOB_NAME &&
  (error instanceof SalvageableDeliveryError ||
    (error instanceof Error && error.name === 'SalvageableDeliveryError'))
