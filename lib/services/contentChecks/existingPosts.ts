import type { Database } from '@/lib/database/types'
import { RECHECK_POST_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import {
  type Status,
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
import { getAttachmentFiles, hasUnpassedFile } from './checkMedia'
import { reportContent } from './reportContent'

// Seconds until a post that is out is checked, by attempt: at once when it
// shows a file that did not pass, else, as after an attempt that could not be
// made, when the checks may be up again: in an hour, six hours and a day.
export const RECHECK_DELAYS = [0, 3_600, 21_600, 86_400]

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
  ),
  files: getAttachmentFiles(status.attachments)
})

/** What a post showed before its edits, which its history still does. */
export const getHistoryContent = async (
  database: Database,
  actor: Actor,
  statusId: string
): Promise<Required<Pick<PostContent, 'texts' | 'files'>>> => {
  const revisions = await database.getStatusEditHistory({ statusId })
  const attachments = revisions.flatMap(({ attachments }) => attachments ?? [])
  const mediaIds = attachments.flatMap(({ mediaId }) =>
    mediaId ? [String(mediaId)] : []
  )
  const medias =
    mediaIds.length > 0
      ? await database.getMediaByIdsForAccount({
          mediaIds,
          accountId: actor.account!.id
        })
      : []
  const stored = new Set(medias.map(({ id }) => String(id)))
  return {
    texts: revisions.flatMap(({ text, summary, pollOptions, attachments }) => [
      text,
      summary,
      ...(pollOptions ?? []),
      ...(attachments ?? []).map(({ name }) => name)
    ]),
    // A deleted upload has no files left to look at.
    files: getAttachmentFiles(
      attachments.filter(
        ({ mediaId }) => !mediaId || stored.has(String(mediaId))
      )
    )
  }
}

/** @throws when nothing would check the post again. */
export const queueRecheck = async (
  statusId: string,
  attempt: number,
  authorActorId?: string
): Promise<void> => {
  const queue = getQueue()
  const delaySeconds = RECHECK_DELAYS[attempt]
  if (delaySeconds && queue.dropsDelayedJobs) {
    throw new Error('This queue cannot check a post again later')
  }
  await queue.publish({
    id: getHashFromString(`${statusId}#recheck/${attempt}/${Date.now()}`),
    name: RECHECK_POST_JOB_NAME,
    data: { statusId, attempt, authorActorId },
    ...(delaySeconds ? { delaySeconds } : {})
  })
}

/**
 * `queueRecheck` for a post that is saved already. Never throws: when nothing
 * would check the post again, the moderators are asked to look at it.
 */
export const recheckSavedPost = async (
  database: Database,
  {
    actorId,
    statusId,
    attempt
  }: { actorId: string; statusId: string; attempt: number }
): Promise<void> => {
  try {
    await queueRecheck(statusId, attempt, actorId)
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

/**
 * Has a post that was just saved checked again: later when it went out
 * unchecked, and at once when it shows a file that did not pass, because a photo
 * can be edited between the check of its post and the post.
 */
export const recheckIfNeeded = async (
  database: Database,
  {
    checked,
    recheck = false,
    moderated = false,
    mediaId
  }: {
    checked: boolean
    recheck?: boolean
    // A moderator let it out as it is, marked as sensitive or not.
    moderated?: boolean
    // The upload that changed, when nothing else did.
    mediaId?: string
  },
  status: Status | null | undefined,
  // Who wrote it, when the post is stored under another actor: an own Bluesky
  // post belongs to the Bluesky account's.
  authorActorId?: string
): Promise<void> => {
  if (!checked || !status || status.type === StatusType.enum.Announce) return
  const files = getAttachmentFiles(status.attachments).filter(
    (file) => mediaId === undefined || file.mediaId === mediaId
  )
  const showsUnpassed =
    !recheck &&
    // The post is saved, so this must not fail the request.
    (await hasUnpassedFile(database, files, {
      sensitive: moderated || Boolean(status.sensitive)
    }).catch(() => true))
  if (!recheck && !showsUnpassed) return
  await recheckSavedPost(database, {
    actorId: authorActorId ?? status.actorId,
    statusId: status.id,
    attempt: recheck ? 1 : 0
  })
}

export type ChangeDecision =
  // `sensitive`: the post has to be marked so. `checked`: `recheckIfNeeded` has
  // to follow once the change is saved; `recheck` when it goes out unchecked.
  | { allowed: true; sensitive: boolean; checked: boolean; recheck: boolean }
  | { allowed: false; error: string; status: 422 | 503 }

export const CHANGE_NOT_CHECKED: ChangeDecision = {
  allowed: true,
  sensitive: false,
  checked: false,
  recheck: false
}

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
  if (!author) return CHANGE_NOT_CHECKED
  const result = await checkContent(database, actor, await getContent())
  if (!result.complete) {
    return author.trustLevel > 0
      ? {
          allowed: true,
          sensitive: result.verdict === 'sensitive',
          checked: true,
          recheck: true
        }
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
        checked: true,
        recheck: false
      }
}
