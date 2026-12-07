// One Bluesky reply change per actor at a time: the request that stores a
// reply, the job that writes it to the PDS (replyWrite.ts) and a delete of the
// actor's own post (reply.ts) all hold this lock, so none runs mid-way through
// another.
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'

import { createBlueskyLock } from './client'

export const BLUESKY_REPLY_LOCK_PREFIX = 'bluesky-reply:'

export const withReplyLock = <T>(
  database: Database,
  actor: Pick<Actor, 'id'>,
  fn: () => Promise<T>
) => createBlueskyLock(database)(`${BLUESKY_REPLY_LOCK_PREFIX}${actor.id}`, fn)
