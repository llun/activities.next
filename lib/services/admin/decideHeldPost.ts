import { NextRequest } from 'next/server'

import type { Database } from '@/lib/database/types'
import { queueHeldPost } from '@/lib/services/contentChecks/newPosts'
import { serializeHeldPost } from '@/lib/services/contentChecks/serializeHeldPosts'
import type { AdminModerator } from '@/lib/services/guards/AdminApiGuard'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { ERROR_503, apiCorsError, apiResponse } from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * A moderator's answer to a post that was kept back: it goes out ('released'),
 * or stays back ('upheld'), which counts against its author's trust level.
 */
export const decideHeldPost = async ({
  req,
  database,
  id,
  moderator,
  decision,
  allowedMethods
}: {
  req: NextRequest
  database: Database
  id: string
  moderator: AdminModerator
  decision: 'released' | 'upheld'
  allowedMethods: HttpMethod[]
}): Promise<Response> => {
  const refuse = (error: string) =>
    apiResponse({
      req,
      allowedMethods,
      data: { error },
      responseStatusCode: 422
    })
  // Who decided is what tells a moderator's release from the checks' own.
  if (!moderator.actorId) return refuse('Admin account has no actor')
  const before = await database.getHeldPost({ id })
  if (!before) return apiCorsError(req, allowedMethods, 404)
  const post = await database.updateHeldPost({
    id,
    from:
      decision === 'released'
        ? ['waiting', 'held', 'upheld']
        : ['waiting', 'held'],
    state: decision,
    decidedByActorId: moderator.actorId
  })
  if (!post) return refuse('This post was decided already.')
  if (decision === 'released') {
    try {
      await queueHeldPost(post)
    } catch (error) {
      logger.error({
        message: 'Failed to queue a released post',
        heldPostId: id,
        err: toLoggableError(error)
      })
      // Back in front of the moderators, so that it can be released again.
      await database.updateHeldPost({ id, from: ['released'], state: 'held' })
      return apiResponse({
        req,
        allowedMethods,
        data: ERROR_503,
        responseStatusCode: 503
      })
    }
  }
  await database.createModerationAction({
    targetActorId: post.actorId,
    moderatorAccountId: moderator.accountId ?? '',
    moderatorActorId: moderator.actorId,
    action: 'none',
    text: `Held post ${id}: ${decision}`
  })
  return apiResponse({
    req,
    allowedMethods,
    data: await serializeHeldPost(database, post)
  })
}
