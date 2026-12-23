import type { Database } from '@/lib/database/types'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import { type TrustLevel } from '@/lib/services/billing/trustLevel'
import type { Actor } from '@/lib/types/domain/actor'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'

import { type StoredFile, checkFiles, getMediaFiles } from './checkMedia'
import { classifyText } from './classifyText'
import {
  type ContentCheckResult,
  ContentCheckUnavailableError,
  combineResults
} from './verdict'

/** What anyone can see of a post. */
export type PostContent = {
  // Body, content warning, alt texts, poll choices.
  texts: (string | null | undefined)[]
  // Uploads, looked at as they are now.
  mediaIds: string[]
  // Files the post shows already (`getAttachmentFiles`).
  files?: StoredFile[]
}

/** Whether posts to this audience are read: everyone can see them. */
export const isCheckedAudience = (visibility: MastodonVisibility) =>
  visibility === 'public' || visibility === 'unlisted'

/**
 * How far to trust the author of a post that has to be checked; null when it
 * does not have to be. Only what an account on a shared domain posts for
 * everyone is read. Posts to followers or to the people they name are not:
 * their files were looked up when they were uploaded (`checkUploads`).
 */
export const getCheckedAuthor = async (
  database: Database,
  actor: Actor,
  visibility: MastodonVisibility
): Promise<{ trustLevel: TrustLevel } | null> => {
  if (!isCheckedAudience(visibility)) return null
  const trust = await getAccountTrust(database, actor)
  return trust?.plan === 'shared' ? { trustLevel: trust.trustLevel } : null
}

/**
 * `complete` is false when a check that could still change the verdict could
 * not be made: only what the other one found is known then.
 */
export type ContentCheck = ContentCheckResult & { complete: boolean }

/** What the checks find in a post: its text and its pictures, side by side. */
export const checkContent = async (
  database: Database,
  actor: Actor,
  { texts, mediaIds, files = [] }: PostContent
): Promise<ContentCheck> => {
  const medias =
    mediaIds.length > 0
      ? await database.getMediaByIdsForAccount({
          mediaIds,
          accountId: actor.account!.id
        })
      : []
  const results = await Promise.allSettled([
    classifyText(texts.filter((text) => text !== null && text !== undefined)),
    checkFiles(database, [...files, ...medias.flatMap(getMediaFiles)])
  ])
  const found: ContentCheckResult[] = []
  let unavailable = false
  for (const result of results) {
    if (result.status === 'fulfilled') found.push(result.value)
    else if (result.reason instanceof ContentCheckUnavailableError) {
      unavailable = true
      logger.warn({
        message: 'A content check could not be made',
        actorId: actor.id,
        err: result.reason
      })
    } else throw result.reason
  }
  const combined = combineResults(found)
  return { ...combined, complete: !unavailable || combined.verdict === 'hold' }
}
