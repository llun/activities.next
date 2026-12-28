import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { recordAttachmentsEdit } from '@/lib/services/statuses/recordAttachmentsEdit'
import { StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { ROUTE_MAP_UPDATE_ERROR } from '@/lib/utils/routeMapUpdateError'

/**
 * Tells other servers that a job changed a post's route map: the old one can
 * show a route the owner has since hidden. The job sets the post's
 * `routeMapUpdateOwed` before it changes the map, and only a queued Update
 * clears it, so a run that dies leaves the Update to the next run. One that
 * cannot queue it also offers the owner the map retry, through `mapError`.
 *
 * Skipped, with its edit revision, for a post that never left this server
 * (`createdUnsent`): an Update could publish it elsewhere, and its Create will
 * carry the current map.
 */
export const sendRouteMapUpdate = async ({
  database,
  actorId,
  statusId,
  addedAttachmentIds,
  removedAttachmentIds,
  stillOwed = false,
  messageId
}: {
  database: Database
  actorId: string
  statusId: string
  addedAttachmentIds: string[]
  removedAttachmentIds?: string[]
  // Another map of the post could not be removed yet.
  stillOwed?: boolean
  messageId: string
}): Promise<void> => {
  // Read now, not when the job started: the post may have been sent meanwhile.
  const status = await database.getStatus({ statusId, withReplies: false })
  if (
    status?.type !== StatusType.enum.Note ||
    !status.routeMapUpdateOwed ||
    status.createdUnsent
  ) {
    return
  }

  const setPrimaryMapError = async (from: string | null, to: string | null) => {
    const files = await database.getFitnessFilesByStatus({ statusId })
    const primary = files.find((file) => file.isPrimary !== false)
    if (primary && (from === null || primary.mapError === from)) {
      await database.updateFitnessFileActivityData(primary.id, { mapError: to })
    }
  }

  const updateId = getHashFromString(
    `${statusId}:${messageId}:send-update-note:fitness-map`
  )
  try {
    await recordAttachmentsEdit({
      database,
      statusId,
      addedAttachmentIds,
      removedAttachmentIds,
      force: true,
      editKey: updateId
    })
    await getQueue().publish({
      id: updateId,
      name: SEND_UPDATE_NOTE_JOB_NAME,
      data: { actorId, statusId }
    })
  } catch (error) {
    await setPrimaryMapError(null, ROUTE_MAP_UPDATE_ERROR)
    throw error
  }
  if (!stillOwed) {
    await database.setStatusRouteMapUpdateOwed({ statusId, owed: false })
  }
  await setPrimaryMapError(ROUTE_MAP_UPDATE_ERROR, null)
}
