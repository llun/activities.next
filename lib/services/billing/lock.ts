import type { Database } from '@/lib/database/types'
import { withImportLock } from '@/lib/services/fitness-files/importLock'

/**
 * Runs `fn` with nobody else changing the account's plan, so that a payment
 * that arrives while the sweep looks at the account waits, and the other way
 * round. Everything that saves what the payment provider says about a plan has
 * to hold it. Not reentrant.
 */
export const withBillingLock = <T>(
  database: Database,
  accountId: string,
  fn: () => Promise<T>
): Promise<T> =>
  withImportLock(database, `billing:${accountId}`, fn, {
    failOnTimeout: true,
    maxWaitMs: 10_000
  })
