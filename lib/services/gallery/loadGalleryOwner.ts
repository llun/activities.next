import { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'

/**
 * The gallery owner named by an `[actor]` route's `@user@domain` segment: a
 * local actor with an account, or null. Remote actors have no gallery pages
 * here, and a missing actor is indistinguishable from one.
 */
export const loadGalleryOwner = async (
  database: Database,
  actorParam: string
): Promise<Actor | null> => {
  let handle: string
  try {
    handle = decodeURIComponent(actorParam)
  } catch {
    return null
  }
  if (!handle.startsWith('@')) return null
  const parts = handle.split('@').slice(1)
  if (parts.length !== 2) return null
  const [username, domain] = parts
  const owner = await database.getActorFromUsername({ username, domain })
  return isLocalAccountActor(owner) ? owner : null
}
