import { Database } from '@/lib/database/types'

/**
 * Whether `actorId` hides who it follows and who follows it from this viewer
 * (Mastodon's `hide_collections`). The owner always sees their own lists; the
 * counts stay public, as on Mastodon.
 */
export const areFollowListsHidden = async (
  database: Database,
  actorId: string,
  viewerActorId: string | null | undefined
): Promise<boolean> => {
  if (actorId === viewerActorId) return false
  const settings = await database.getActorSettings({ actorId })
  return settings?.hideCollections === true
}
