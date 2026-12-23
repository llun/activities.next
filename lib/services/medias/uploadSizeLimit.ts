import { Database } from '@/lib/database/types'
import { getAccountEntitlements } from '@/lib/services/billing/entitlements'
import type { PlanLimits } from '@/lib/services/billing/plans'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'

/** The server's cap, or a plan's own on that kind of file when it is lower. */
export const capToPlan = (
  maxFileSize: number,
  limits: Pick<PlanLimits, 'maxImageBytes' | 'maxVideoBytes'> | null,
  mimeType: string
): number =>
  limits
    ? Math.min(
        maxFileSize,
        mimeType.startsWith('image/')
          ? limits.maxImageBytes
          : limits.maxVideoBytes
      )
    : maxFileSize

/**
 * The per-file upload cap: the instance's `media.maxFileSize` server setting,
 * resolved env -> database -> default, or the cap `accountId`'s plan puts on
 * that kind of file when it is lower.
 *
 * This check used to be a synchronous Zod `.refine` on `FileSchema` reading
 * `getConfig().mediaStorage?.maxFileSize ?? MAX_FILE_SIZE`, which got the
 * database-backed setting wrong in both directions: a cap an admin lowered
 * (with no env var set) was never enforced, and a cap they raised above the
 * built-in default was rejected anyway — while `/api/v[12]/instance` advertised
 * the resolved value as `image_size_limit`/`video_size_limit`. Resolving it
 * needs a database read, so the check moved out of the schema and into the
 * async handlers that accept an upload.
 */
export const getMaxMediaUploadSize = async (
  database: Database | null | undefined,
  accountId: string | null | undefined,
  mimeType: string
): Promise<number> => {
  const { media } = await getResolvedServerSettings(database)
  if (!database || !accountId) return media.maxFileSize
  const { limits } = await getAccountEntitlements(database, accountId)
  return capToPlan(media.maxFileSize, limits, mimeType)
}

/**
 * True when any of the given uploads exceeds its cap. Absent entries (an
 * optional thumbnail, say) are ignored. `accountId` is whose plan counts; null
 * for an upload that belongs to the server (a custom emoji).
 */
export const exceedsMaxMediaUploadSize = async (
  files: (Pick<File, 'size' | 'type'> | undefined | null)[],
  database: Database | null | undefined,
  accountId: string | null | undefined
): Promise<boolean> => {
  for (const file of files) {
    if (!file) continue
    if (
      file.size > (await getMaxMediaUploadSize(database, accountId, file.type))
    ) {
      return true
    }
  }
  return false
}
