import { Database } from '@/lib/database/types'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { Actor } from '@/lib/types/domain/actor'
import { Status } from '@/lib/types/domain/status'

import { isUrl } from './fetchEphemeralRemoteStatus'
import { getReadableStatusForAction } from './getReadableStatusForAction'

interface ResolveInteractionStatusParams {
  database: Database
  currentActor: Actor
  uri: string
}

/**
 * Resolves the post a remote server sent a visitor to interact with (the
 * FEP-3b86 Object intent lands on /authorize_interaction with the post's id or
 * permalink in `uri`). A stored row is found by its id or its `url`; anything
 * else goes through the store-first action helper, which refuses served
 * domains, blocked servers, non-public notes and rows the viewer can't read, so
 * the page only ever opens a post the viewer may already see.
 */
export const resolveInteractionStatus = async ({
  database,
  currentActor,
  uri
}: ResolveInteractionStatusParams): Promise<Status | null> => {
  if (!isUrl(uri)) return null

  const byUrl = await database.getStatusFromUrl({
    url: uri,
    currentActorId: currentActor.id
  })
  if (byUrl) {
    const canRead = await canActorReadStatus({
      database,
      status: byUrl,
      currentActor
    })
    return canRead ? byUrl : null
  }

  return getReadableStatusForAction({
    database,
    statusId: uri,
    currentActor
  })
}
