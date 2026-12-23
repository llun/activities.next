import type { Database } from '@/lib/database/types'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type MastodonVisibility,
  getStatusVisibility
} from '@/lib/utils/getVisibility'

import {
  type PostContent,
  checkContent,
  getCheckedAuthor
} from './checkContent'
import { reportContent } from './reportContent'
import { type ContentCheckResult, combineResults } from './verdict'

/** The audience of a stored post; everyone's when it is not there. */
export const getStoredStatusVisibility = async (
  database: Database,
  statusId: string
): Promise<MastodonVisibility> => {
  const status = await database.getStatus({ statusId, withReplies: false })
  return status ? getStatusVisibility(status) : 'public'
}

/**
 * What the checks find in a post of an import, or null when they could not be
 * made. Always fine for an account or an audience without checks.
 */
export const checkImport = async (
  database: Database,
  actor: Actor,
  getVisibility: () => MastodonVisibility | Promise<MastodonVisibility>,
  content: PostContent
): Promise<ContentCheckResult | null> => {
  const trust = await getAccountTrust(database, actor)
  if (
    trust?.plan !== 'shared' ||
    !(await getCheckedAuthor(database, actor, await getVisibility()))
  ) {
    return combineResults([])
  }
  return checkContent(database, actor, content)
}

/**
 * Whether a job may put this content of an import on a post that everyone can
 * see. Nobody is there to be told, so what the checks object to, or cannot
 * check, is left out. An uploaded file stays among the author's files, and is
 * checked as any other when they post it.
 */
export const isImportAllowed = async (
  database: Database,
  actor: Actor,
  getVisibility: () => MastodonVisibility | Promise<MastodonVisibility>,
  content: PostContent
): Promise<boolean> => {
  const result = await checkImport(database, actor, getVisibility, content)
  if (result?.verdict === 'hold') {
    await reportContent(database, {
      actorId: actor.id,
      comment: `Something in an import was not published. Reason: ${result.reasons.join(', ')}`
    })
  }
  return result?.verdict === 'ok'
}
