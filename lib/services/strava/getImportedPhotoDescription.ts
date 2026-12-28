import type { Database } from '@/lib/database/types'
import {
  getStoredStatusVisibility,
  isImportAllowed
} from '@/lib/services/contentChecks/isImportAllowed'
import { getActivityPhotoDescription } from '@/lib/services/fitness-files/activityPhotoDescription'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

const isNameAllowed = async (
  database: Database,
  actor: Actor,
  statusId: string,
  name: string
): Promise<boolean> => {
  try {
    return await isImportAllowed(
      database,
      actor,
      () => getStoredStatusVisibility(database, statusId),
      { texts: [name], mediaIds: [] }
    )
  } catch (error) {
    logger.warn({
      message:
        'Could not check the name of an imported activity, so its photos are described by sport',
      actorId: actor.id,
      statusId,
      err: toLoggableError(error)
    })
    return false
  }
}

/**
 * `getActivityPhotoDescription` for the photos an import puts on a post. The
 * description is as public as the post, so a name the content check refuses,
 * or cannot check, is left out and the photos are described by the sport. Call
 * it once per post, and only when there is a photo to describe: a refused name
 * can file a report.
 */
export const getImportedPhotoDescription = async ({
  database,
  actor,
  statusId,
  activityName,
  activityType
}: {
  database: Database
  actor: Actor
  statusId: string
  activityName?: string | null
  activityType?: string | null
}): Promise<string> => {
  const name = activityName?.trim()
  const allowed =
    !!name && (await isNameAllowed(database, actor, statusId, name))
  return getActivityPhotoDescription({
    activityName: allowed ? name : null,
    activityType
  })
}
