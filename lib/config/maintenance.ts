// Periodic maintenance (see docs/maintenance.md → Scheduled maintenance sweep).
// Read from the environment on every call, at runtime.

export const DEFAULT_QUEUE_RETENTION_DAYS = 15
const MAX_QUEUE_RETENTION_DAYS = 3650

export type MaintenanceSchedule = 'internal' | 'external'

export type MaintenanceConfig = {
  /**
   * `internal` (default): the server runs its sweeps on in-process timers.
   * `external`: an outside scheduler publishes the maintenance sweep job, and
   * the timers stay off (a host that freezes the CPU between requests, such as
   * Cloud Run with request-based billing, cannot run them on time).
   */
  schedule: MaintenanceSchedule
  /**
   * Days a dead-lettered job, or a queue row that failed (or is stuck, when the
   * queue is not `database`), is kept before the sweep deletes it (completed
   * rows have their own 7-day purge).
   */
  queueRetentionDays: number
}

export const getMaintenanceConfig = ({
  onInvalid
}: { onInvalid?: (message: string) => void } = {}): MaintenanceConfig => {
  let schedule: MaintenanceSchedule = 'internal'
  const rawSchedule = process.env.ACTIVITIES_MAINTENANCE_SCHEDULE?.trim()
  if (rawSchedule) {
    if (rawSchedule === 'internal' || rawSchedule === 'external') {
      schedule = rawSchedule
    } else {
      onInvalid?.(
        'ACTIVITIES_MAINTENANCE_SCHEDULE must be internal or external; using internal'
      )
    }
  }

  let queueRetentionDays = DEFAULT_QUEUE_RETENTION_DAYS
  const rawRetention = process.env.ACTIVITIES_QUEUE_RETENTION_DAYS?.trim()
  if (rawRetention) {
    const parsed = Number(rawRetention)
    if (
      Number.isInteger(parsed) &&
      parsed >= 1 &&
      parsed <= MAX_QUEUE_RETENTION_DAYS
    ) {
      queueRetentionDays = parsed
    } else {
      onInvalid?.(
        `ACTIVITIES_QUEUE_RETENTION_DAYS must be a whole number of days from 1 to ${MAX_QUEUE_RETENTION_DAYS}; using the default ${DEFAULT_QUEUE_RETENTION_DAYS}`
      )
    }
  }

  return { schedule, queueRetentionDays }
}
