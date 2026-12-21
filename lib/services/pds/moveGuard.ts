import type { Database } from '@/lib/database/types'

import { PdsError, PdsMoveOutPendingError } from './errors'
import { readMoveOutSession } from './moveSession'
import { getMovedToHost } from './moved'

/**
 * Refuses a write to the account's data while a move out is under way or
 * after the account switched away: a move snapshots the repo, so nothing may
 * land in between. Repo writes and Spaces writes both call it.
 */
export const refusePdsWriteWhileMoving = async (
  database: Database,
  did: string
): Promise<void> => {
  const repo = await database.getPdsRepo({ did })
  const movedTo = repo ? getMovedToHost(repo) : null
  if (movedTo) {
    throw new PdsError(
      `This Bluesky account has moved to ${movedTo}.`,
      'AccountMoved',
      409
    )
  }
  if (await readMoveOutSession(database, did)) {
    throw new PdsMoveOutPendingError()
  }
}
