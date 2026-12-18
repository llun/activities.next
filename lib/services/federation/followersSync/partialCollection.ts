import type { Database } from '@/lib/database/types'

import { isIdUnderPrefix } from './digest'

// The ids a partial followers collection lists for a requester on `prefix`
// (`scheme://host`): the same set the sending side digests for an inbox there.
// The database narrows to the prefix's host (`follows.actorHost`, the parsed
// host of the follower id, a superset of the ids under the raw prefix);
// isIdUnderPrefix then applies the exact, raw-text rule both sides digest by.
export const getLocalFollowersOnHost = async ({
  database,
  actorId,
  prefix
}: {
  database: Database
  actorId: string
  prefix: string
}): Promise<string[]> => {
  let actorHost: string
  try {
    actorHost = new URL(prefix).host
  } catch {
    return []
  }
  return (
    await database.getAcceptedFollowerIds({ targetActorId: actorId, actorHost })
  )
    .filter((id) => isIdUnderPrefix(id, prefix))
    .sort()
}
