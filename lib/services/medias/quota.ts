import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { getAccountEntitlements } from '@/lib/services/billing/entitlements'
import { Actor } from '@/lib/types/domain/actor'

import { DEFAULT_QUOTA_PER_ACCOUNT } from './constants'
import type { MediaSchema } from './types'

/**
 * How many bytes the account may store: its plan's, or the server's quota for
 * an account without one.
 */
export const getQuotaLimit = async (
  database: Pick<Database, 'getBillingSubscription'>,
  accountId: string
): Promise<number> => {
  const { limits } = await getAccountEntitlements(database, accountId)
  if (limits) return limits.storageBytes
  return getServerQuotaLimit()
}

export const getServerQuotaLimit = (): number => {
  const config = getConfig()
  return (
    config.fitnessStorage?.quotaPerAccount ??
    config.mediaStorage?.quotaPerAccount ??
    DEFAULT_QUOTA_PER_ACCOUNT
  )
}

export const checkQuotaAvailable = async (
  database: Database,
  actor: Pick<Actor, 'id'>,
  requiredBytes: number
): Promise<{ available: boolean; used: number; limit: number }> => {
  // Get the accountId from the actor
  const actorData = await database.getActorFromId({ id: actor.id })
  const accountId = actorData?.account?.id
  if (!accountId) {
    return { available: false, used: 0, limit: getServerQuotaLimit() }
  }

  const [limit, mediaUsed, fitnessUsed] = await Promise.all([
    getQuotaLimit(database, accountId),
    database.getStorageUsageForAccount({
      accountId
    }),
    database.getFitnessStorageUsageForAccount({
      accountId
    })
  ])

  const used = mediaUsed + fitnessUsed

  const available = used + requiredBytes <= limit
  return { available, used, limit }
}

// What one upload should reserve. `createMedia` meters the original's STORED
// bytes plus the thumbnail's STORED bytes, so this is best-effort rather than
// exact: a lossy JPEG can re-encode into a near-lossless WebP larger than it
// arrived as. Reserving nothing for the thumbnail was worse — an upload that
// fits only without it was accepted and left the account over its quota. The
// original under-counts the same way, which is why `saveMediaFile` checks the
// encoded sizes again before writing the row.
export const getUploadQuotaReservation = (media: MediaSchema) =>
  media.file.size + (media.thumbnail?.size ?? 0)
