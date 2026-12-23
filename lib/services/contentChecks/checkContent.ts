import type { Database } from '@/lib/database/types'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import { type TrustLevel } from '@/lib/services/billing/trustLevel'
import type { Actor } from '@/lib/types/domain/actor'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'

import { checkMedia } from './checkMedia'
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
  mediaIds: string[]
}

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
  if (visibility !== 'public' && visibility !== 'unlisted') return null
  const trust = await getAccountTrust(database, actor)
  return trust?.plan === 'shared' ? { trustLevel: trust.trustLevel } : null
}

/**
 * What the checks find in a post, or null when they could not be made. Text
 * and pictures are checked at the same time; what one finds counts even when
 * the other could not be made.
 */
export const checkContent = async (
  database: Database,
  actor: Actor,
  { texts, mediaIds }: PostContent
): Promise<ContentCheckResult | null> => {
  const results = await Promise.allSettled([
    classifyText(texts.filter((text) => text !== null && text !== undefined)),
    checkMedia(database, { accountId: actor.account!.id, mediaIds })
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
  return unavailable && combined.verdict !== 'hold' ? null : combined
}
