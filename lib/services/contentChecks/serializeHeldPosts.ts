import type { HeldPost } from '@/lib/database/domains/contentCheck/types'
import type { Database } from '@/lib/database/types'
import { hydrateMediaAttachments } from '@/lib/services/statuses/scheduledStatusSerializer'
import type { Actor } from '@/lib/types/domain/actor'
import { HeldPost as MastodonHeldPost } from '@/lib/types/mastodon/heldPost'
import { getISOTimeUTC } from '@/lib/utils/getISOTimeUTC'
import { getClientStatusId } from '@/lib/utils/publicId'

import { describeHeldPost } from './newPosts'
import { MAX_AUTHOR_HELD_POSTS } from './unsentHeldPosts'

// As `appealHeldPost` and `deleteHeldPost` decide it.
const isHeldPostAppealable = ({ state, appealedAt }: HeldPost) =>
  (state === 'held' || state === 'upheld') && appealedAt === null
const isHeldPostDeletable = ({ state, decidedAt }: HeldPost) =>
  state === 'failed' ||
  ((state === 'waiting' || state === 'held') && decidedAt === null)

export const serializeHeldPost = async (
  database: Database,
  post: HeldPost,
  // Read from the author when it is left out.
  accountId?: string
): Promise<MastodonHeldPost> => {
  const { draft } = post
  const [media, status] = await Promise.all([
    hydrateMediaAttachments(database, post.actorId, draft.mediaIds, accountId),
    post.statusId
      ? database.getStatus({ statusId: post.statusId, withReplies: false })
      : null
  ])
  return MastodonHeldPost.parse({
    id: post.id,
    state: post.state,
    reasons: post.reasons,
    message: describeHeldPost(post),
    created_at: getISOTimeUTC(post.createdAt),
    text: draft.text,
    spoiler_text: draft.summary ?? '',
    visibility: draft.visibility ?? null,
    sensitive: draft.sensitive,
    poll_options: draft.poll?.options ?? [],
    media_attachments: media,
    status_id: status ? getClientStatusId(status) : null,
    appeal:
      post.appealText !== null && post.appealedAt !== null
        ? {
            text: post.appealText,
            created_at: getISOTimeUTC(post.appealedAt)
          }
        : null,
    can_appeal: isHeldPostAppealable(post),
    can_delete: isHeldPostDeletable(post)
  })
}

// How long the author is shown a post that a moderator kept back.
const UPHELD_VISIBLE_MS = 30 * 24 * 60 * 60 * 1000

/** The author's posts that are not out, for the Drafts page, newest first. */
export const getAuthorHeldPosts = async (
  database: Database,
  actor: Actor,
  now: number
): Promise<MastodonHeldPost[]> => {
  const posts = await database.getHeldPosts({
    actorId: actor.id,
    states: ['waiting', 'held', 'released', 'failed', 'upheld'],
    limit: MAX_AUTHOR_HELD_POSTS
  })
  return Promise.all(
    posts
      .filter(
        ({ state, decidedAt }) =>
          state !== 'upheld' || (decidedAt ?? 0) > now - UPHELD_VISIBLE_MS
      )
      .map((post) => serializeHeldPost(database, post, actor.account?.id))
  )
}
