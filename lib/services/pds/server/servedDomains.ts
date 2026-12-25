import type { Database } from '@/lib/database/types'
import {
  refreshServedDomains,
  startServedDomainRefresher
} from '@/lib/services/domains/servedDomainSnapshot'

/**
 * Loads the served-domain snapshot and keeps it on a timer for the life of the
 * PDS server. A firehose upgrade is answered synchronously from it and gets a
 * 404 once it is stale, so on-demand reloads are not enough here. Always starts
 * the timer: `instrumentation.ts` shares this snapshot and has already loaded
 * it, but without a timer when `ACTIVITIES_MAINTENANCE_SCHEDULE=external`.
 */
export const keepServedDomainsFresh = async (
  database: Database
): Promise<void> => {
  startServedDomainRefresher(database)
  await refreshServedDomains(database)
}
