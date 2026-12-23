import type { HeldPost } from '@/lib/database/domains/contentCheck/types'
import type { Database } from '@/lib/database/types'
import { hydrateMediaAttachments } from '@/lib/services/statuses/scheduledStatusSerializer'
import { HeldPost as MastodonHeldPost } from '@/lib/types/mastodon/heldPost'
import { getISOTimeUTC } from '@/lib/utils/getISOTimeUTC'
import { getClientStatusId } from '@/lib/utils/publicId'

import { describeHeldPost } from './newPosts'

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
        : null
  })
}
