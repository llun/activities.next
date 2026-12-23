import type { Database } from '@/lib/database/types'
import { RECHECK_POST_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type StatusNote,
  type StatusPoll,
  StatusType
} from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  type PostContent,
  checkContent,
  getCheckedAuthor
} from './checkContent'
import { reportContent } from './reportContent'

// Seconds until a post that went out unchecked is checked again: after an
// hour, six hours and a day.
export const RECHECK_DELAYS = [3_600, 21_600, 86_400]

export const getStatusContent = (
  status: StatusNote | StatusPoll
): PostContent => ({
  texts: [
    status.text,
    status.summary,
    ...status.attachments.map(({ name }) => name),
    ...(status.type === StatusType.enum.Poll
      ? status.choices.map(({ title }) => title)
      : [])
  ],
  mediaIds: status.attachments.flatMap(({ mediaId, isRouteMap }) =>
    // The server drew the route map itself.
    mediaId && !isRouteMap ? [String(mediaId)] : []
  )
})

export const queueRecheck = async (
  statusId: string,
  attempt: number = 0
): Promise<void> => {
  const queue = getQueue()
  if (queue.dropsDelayedJobs) return
  await queue.publish({
    id: getHashFromString(`${statusId}#recheck/${attempt}/${Date.now()}`),
    name: RECHECK_POST_JOB_NAME,
    data: { statusId, attempt },
    delaySeconds: RECHECK_DELAYS[attempt]
  })
}

/**
 * `queueRecheck` for a post that is saved already. Never throws: when nothing
 * would check the post again, the moderators are asked to look at it.
 */
export const recheckSavedPost = async (
  database: Database,
  { actorId, statusId }: { actorId: string; statusId: string }
): Promise<void> => {
  try {
    await queueRecheck(statusId)
  } catch (error) {
    logger.error({
      message: 'Failed to queue the check of a published post',
      statusId,
      err: toLoggableError(error)
    })
    await reportContent(database, {
      actorId,
      statusIds: [statusId],
      comment: 'This post was published without being checked.'
    })
  }
}

export type ChangeDecision =
  // `sensitive`: the post has to be marked so. `recheck`: it went unchecked,
  // and `recheckSavedPost` has to follow once the change is saved.
  | { allowed: true; sensitive: boolean; recheck: boolean }
  | { allowed: false; error: string; status: 422 | 503 }

/**
 * Checks content that cannot be kept back for a while: an edit of a post that
 * is out, or a post that goes to Bluesky at once. It is refused instead, and
 * what was there before stays.
 */
export const decideChange = async (
  database: Database,
  actor: Actor,
  visibility: MastodonVisibility,
  getContent: () => PostContent | Promise<PostContent>
): Promise<ChangeDecision> => {
  const author = await getCheckedAuthor(database, actor, visibility)
  if (!author) return { allowed: true, sensitive: false, recheck: false }
  const result = await checkContent(database, actor, await getContent())
  if (!result) {
    return author.trustLevel > 0
      ? { allowed: true, sensitive: false, recheck: true }
      : {
          allowed: false,
          error:
            'This cannot be checked right now. Try again in a few minutes.',
          status: 503
        }
  }
  return result.verdict === 'hold'
    ? {
        allowed: false,
        error: `This cannot be published. Reason: ${result.reasons.join(', ')}.`,
        status: 422
      }
    : {
        allowed: true,
        sensitive: result.verdict === 'sensitive',
        recheck: false
      }
}
