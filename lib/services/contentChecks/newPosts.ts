import { randomUUID } from 'node:crypto'

import type {
  HeldPost,
  PostDraft
} from '@/lib/database/domains/contentCheck/types'
import { IdempotencyConflictError } from '@/lib/database/domains/idempotency/types'
import type { Database } from '@/lib/database/types'
import { PROCESS_HELD_POST_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import {
  type PostContent,
  checkContent,
  getCheckedAuthor
} from './checkContent'
import { emailHeldPostAuthor } from './emailHeldPostAuthor'
import { heldPostReference } from './heldPostReports'
import { reportContent } from './reportContent'

// Seconds between the tries at checking a post its first check could not be
// made for: about 10 minutes in all.
export const HELD_POST_RETRY_DELAYS = [30, 60, 150, 360]

export const NOT_CHECKED_REASON = 'it could not be checked'

export const getDraftContent = async (
  database: Database,
  actor: Actor,
  {
    text,
    summary,
    poll,
    mediaIds
  }: {
    text: string
    summary?: string | null
    poll?: { options: string[] } | null
    mediaIds: string[]
  }
): Promise<PostContent> => {
  const medias = await database.getMediaByIdsForAccount({
    mediaIds,
    accountId: actor.account!.id
  })
  return {
    texts: [
      text,
      summary,
      ...(poll?.options ?? []),
      ...medias.flatMap(({ description, details }) => [
        description,
        // Can become hashtags of the post (`appendSubjectHashtags`).
        details?.subjectName,
        details?.subjectScientificName
      ])
    ],
    mediaIds
  }
}

/** Queues the next step of a kept-back post; `attempt` counts its checks. */
export const queueHeldPost = (
  { id, state, updatedAt }: HeldPost,
  {
    attempt = 0,
    delaySeconds
  }: { attempt?: number; delaySeconds?: number } = {}
) =>
  getQueue().publish({
    id: getHashFromString(`${id}#${state}/${updatedAt}/${attempt}`),
    name: PROCESS_HELD_POST_JOB_NAME,
    data: { heldPostId: id, attempt },
    ...(delaySeconds ? { delaySeconds } : {})
  })

/** A post is up to a moderator now: tells the moderators, and its author. */
export const reportHeldPost = async (database: Database, post: HeldPost) => {
  await reportContent(database, {
    actorId: post.actorId,
    comment: `A post is kept back until a moderator decides. Reason: ${post.reasons.join(', ')}. ${heldPostReference(post.id)}`
  })
  await emailHeldPostAuthor(database, post)
}

export type NewPostDecision =
  // `checked`: `recheckIfNeeded` has to follow once the post is made.
  | { action: 'publish'; sensitive: boolean; checked: boolean }
  | { action: 'hold'; post: HeldPost }

/**
 * Checks a post before it is made. One the checks object to, or could not
 * check, is kept as a held post instead (`held_posts`), out of `statuses`, so
 * nobody but its author and the moderators can come across it. The caller
 * makes the post only when told to `publish`, marked sensitive as asked.
 */
export const decideNewPost = async ({
  database,
  actor,
  draft,
  visibility
}: {
  database: Database
  actor: Actor
  draft: PostDraft
  // The post's audience, also when `draft` leaves it to the post replied to.
  visibility: MastodonVisibility
}): Promise<NewPostDecision> => {
  const publish = {
    action: 'publish',
    sensitive: draft.sensitive,
    checked: false
  } as const
  if (!(await getCheckedAuthor(database, actor, visibility))) return publish

  // A repeated request gets the answer the first one got.
  const { idempotency } = draft
  const made =
    idempotency &&
    (await database.getIdempotencyKey({
      actorId: actor.id,
      key: idempotency.key
    }))
  if (made) {
    if (made.contentHash !== idempotency.contentHash) {
      throw new IdempotencyConflictError()
    }
    // The create answers with that post.
    return publish
  }
  const earlier = idempotency
    ? await database.getHeldPostByIdempotencyKey({
        actorId: actor.id,
        key: idempotency.key
      })
    : null
  const refuseOtherContent = (post: HeldPost) => {
    if (post.draft.idempotency?.contentHash !== idempotency?.contentHash) {
      throw new IdempotencyConflictError()
    }
  }
  if (earlier) {
    refuseOtherContent(earlier)
    if (earlier.state === 'waiting') {
      // The first request may have ended before it queued the check.
      await queueHeldPost(earlier, { delaySeconds: HELD_POST_RETRY_DELAYS[0] })
    }
    return { action: 'hold', post: earlier }
  }

  const result = await checkContent(
    database,
    actor,
    await getDraftContent(database, actor, draft)
  )
  if (result.complete && result.verdict !== 'hold') {
    return {
      action: 'publish',
      sensitive: draft.sensitive || result.verdict === 'sensitive',
      checked: true
    }
  }

  // Without a queue that can wait there is no later try.
  const waits = !result.complete && !getQueue().dropsDelayedJobs
  const id = randomUUID()
  let post = await database.createHeldPost({
    id,
    actorId: actor.id,
    draft,
    state: waits ? 'waiting' : 'held',
    reasons: result.complete
      ? result.reasons
      : waits
        ? []
        : [...result.reasons, NOT_CHECKED_REASON]
  })
  // Two requests with one key at once: the first one sees to the post.
  if (post.id !== id) {
    refuseOtherContent(post)
    return { action: 'hold', post }
  }
  if (post.state === 'waiting') {
    try {
      await queueHeldPost(post, { delaySeconds: HELD_POST_RETRY_DELAYS[0] })
    } catch (error) {
      // Nothing would try it again, so it is a moderator's to decide.
      logger.error({
        message: 'Failed to queue the check of a held post',
        heldPostId: post.id,
        err: toLoggableError(error)
      })
      post =
        (await database.updateHeldPost({
          id: post.id,
          from: ['waiting'],
          state: 'held',
          reasons: [NOT_CHECKED_REASON]
        })) ?? post
    }
  }
  if (post.state === 'held') await reportHeldPost(database, post)
  return { action: 'hold', post }
}

/** What the author of a post that was kept back is told. */
export const describeHeldPost = ({ state, reasons }: HeldPost): string => {
  switch (state) {
    case 'waiting':
      return 'New posts cannot be checked right now. Your post is saved and goes out as soon as it is checked.'
    case 'held':
      return `Your post is saved, but a moderator has to look at it before it goes out. Reason: ${reasons.join(', ')}.`
    case 'upheld':
      return `A moderator decided not to publish this post. Reason: ${reasons.join(', ')}.`
    case 'failed':
      return 'This post could not be published.'
    case 'released':
    case 'published':
      return 'This post was checked and goes out by itself.'
  }
}
