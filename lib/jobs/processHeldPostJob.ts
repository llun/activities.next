import { z } from 'zod'

import type { HeldPost } from '@/lib/database/domains/contentCheck/types'
import {
  IdempotencyConflictError,
  IdempotencyDeletedError
} from '@/lib/database/domains/idempotency/types'
import type { Database } from '@/lib/database/types'
import { isMovedActor } from '@/lib/services/accounts/movedAccount'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import { isAccountReadOnly } from '@/lib/services/billing/readOnlyWrites'
import { checkContent } from '@/lib/services/contentChecks/checkContent'
import { getMediaFiles } from '@/lib/services/contentChecks/checkMedia'
import { emailHeldPostAuthor } from '@/lib/services/contentChecks/emailHeldPostAuthor'
import { recheckIfNeeded } from '@/lib/services/contentChecks/existingPosts'
import {
  HELD_POST_RETRY_DELAYS,
  NOT_CHECKED_REASON,
  getDraftContent,
  queueHeldPost,
  reportHeldPost
} from '@/lib/services/contentChecks/newPosts'
import { isActorModerationBlocked } from '@/lib/services/guards/accountState'
import { publishPostDraft } from '@/lib/services/statuses/publishPostDraft'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { createJobHandle } from './createJobHandle'
import { PROCESS_HELD_POST_JOB_NAME } from './names'

const JobData = z.object({
  heldPostId: z.string(),
  attempt: z.number().int().nonnegative().default(0)
})

// Tries the checks of a waiting post again. The post as it may go out now, or
// null when it stays back.
const checkWaiting = async (
  database: Database,
  actor: Actor,
  post: HeldPost,
  attempt: number
): Promise<HeldPost | null> => {
  const hold = async (reasons: string[]) => {
    const held = await database.updateHeldPost({
      id: post.id,
      from: ['waiting'],
      state: 'held',
      reasons
    })
    if (held) await reportHeldPost(database, held)
    return null
  }
  const { draft } = post
  const result = await checkContent(
    database,
    actor,
    await getDraftContent(database, actor, draft)
  )
  if (result.verdict === 'hold') return hold(result.reasons)
  if (!result.complete) {
    const delaySeconds = HELD_POST_RETRY_DELAYS[attempt + 1]
    if (delaySeconds) {
      await queueHeldPost(post, { attempt: attempt + 1, delaySeconds })
      return null
    }
    // The checks are down for longer: a new account's post is a moderator's to
    // decide, anybody else's goes out and is checked later.
    const trust = await getAccountTrust(database, actor)
    if (trust?.trustLevel === 0)
      return hold([...result.reasons, NOT_CHECKED_REASON])
  }
  return database.updateHeldPost({
    id: post.id,
    from: ['waiting'],
    state: 'released',
    draft: {
      ...draft,
      sensitive: draft.sensitive || result.verdict === 'sensitive'
    },
    reasons: result.complete
      ? result.reasons
      : [...result.reasons, NOT_CHECKED_REASON]
  })
}

const publish = async (database: Database, actor: Actor, post: HeldPost) => {
  let status: Status | null = null
  // A moved, suspended or unpaid account can no longer post.
  if (
    !isMovedActor(actor) &&
    !isActorModerationBlocked(actor) &&
    !(await isAccountReadOnly(database, actor.account?.id))
  ) {
    // So that neither the post nor an edit of it is stopped for a picture that
    // a moderator let out.
    if (post.decidedByActorId && actor.account) {
      const medias = await database.getMediaByIdsForAccount({
        mediaIds: post.draft.mediaIds,
        accountId: actor.account.id
      })
      await database.releaseMedia({
        paths: medias.flatMap(getMediaFiles).map(({ path }) => path)
      })
    }
    try {
      status = await publishPostDraft({
        database,
        actor,
        draft: post.draft,
        idempotency: post.draft.idempotency ?? {
          key: `held-${post.id}`,
          contentHash: post.id
        }
      })
    } catch (error) {
      // It can never be published under its key. Anything else is tried again
      // by the queue.
      if (
        !(error instanceof IdempotencyDeletedError) &&
        !(error instanceof IdempotencyConflictError)
      ) {
        throw error
      }
      logger.warn({
        message: 'A held post could not be published under its Idempotency-Key',
        heldPostId: post.id,
        err: toLoggableError(error)
      })
    }
  }
  await recheckIfNeeded(
    database,
    {
      checked: true,
      // Nobody checked it: not the checks, and no moderator.
      recheck:
        !post.decidedByActorId && post.reasons.includes(NOT_CHECKED_REASON),
      moderated: Boolean(post.decidedByActorId)
    },
    status
  )
  const settled = await database.updateHeldPost({
    id: post.id,
    from: ['released'],
    ...(status
      ? { state: 'published', statusId: status.id }
      : { state: 'failed' })
  })
  // Nothing to say about one that only had to wait for its check.
  if (settled && (settled.state === 'failed' || settled.decidedByActorId)) {
    await emailHeldPostAuthor(database, settled)
  }
}

/** Moves a kept-back post on: checks one that waits, publishes a released one. */
export const processHeldPostJob = createJobHandle(
  PROCESS_HELD_POST_JOB_NAME,
  async (database, message) => {
    const { heldPostId, attempt } = JobData.parse(message.data)
    const post = await database.getHeldPost({ id: heldPostId })
    const actor = post && (await database.getActorFromId({ id: post.actorId }))
    if (!actor) return
    const released =
      post.state === 'waiting'
        ? await checkWaiting(database, actor, post, attempt)
        : post
    if (released?.state === 'released') await publish(database, actor, released)
  }
)
