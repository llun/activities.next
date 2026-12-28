import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { recordAttachmentsEdit } from '@/lib/services/statuses/recordAttachmentsEdit'
import { StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'

/**
 * The file's `mapError` from before a job changes the post's map until its
 * Update is queued, so a job that dies or cannot queue it leaves the Update
 * owed: the next map retry or regeneration sends it, even when it finds no map
 * left to change.
 */
export const ROUTE_MAP_UPDATE_ERROR =
  'Other servers may still show the previous route map'

// A removal that failed can have deleted the attachment before it did.
export const ROUTE_MAP_REMOVAL_ERROR = 'Failed to remove the route map'

export const owesRouteMapUpdate = (mapError?: string | null): boolean =>
  mapError === ROUTE_MAP_UPDATE_ERROR || mapError === ROUTE_MAP_REMOVAL_ERROR

/**
 * Tells other servers that a job changed a post's route map: the old one can
 * show a route the owner has since hidden. Clears `ROUTE_MAP_UPDATE_ERROR` from
 * the files once done, and records it when it fails.
 *
 * Skipped, with its edit revision, for a post an import created without
 * sending it (`createdUnsent`): no other server has it, and an Update could
 * publish it there. A post from before the marker counts as sent.
 */
export const sendRouteMapUpdate = async ({
  database,
  actorId,
  statusId,
  fitnessFileIds,
  addedAttachmentIds,
  removedAttachmentIds,
  changedEarlier,
  messageId
}: {
  database: Database
  actorId: string
  statusId: string
  fitnessFileIds: string[]
  addedAttachmentIds: string[]
  removedAttachmentIds?: string[]
  // An earlier run owed this Update, see owesRouteMapUpdate.
  changedEarlier: boolean
  messageId: string
}): Promise<void> => {
  try {
    // Read now, not when the job started: the post may have been sent meanwhile.
    const status = await database.getStatus({ statusId, withReplies: false })
    if (status?.type === StatusType.enum.Note && !status.createdUnsent) {
      const updateId = getHashFromString(
        `${statusId}:${messageId}:send-update-note:fitness-map`
      )
      await recordAttachmentsEdit({
        database,
        statusId,
        addedAttachmentIds,
        removedAttachmentIds,
        changedEarlier,
        editKey: updateId
      })
      await getQueue().publish({
        id: updateId,
        name: SEND_UPDATE_NOTE_JOB_NAME,
        data: { actorId, statusId }
      })
    }

    for (const id of fitnessFileIds) {
      const file = await database.getFitnessFile({ id })
      if (file?.mapError === ROUTE_MAP_UPDATE_ERROR) {
        await database.updateFitnessFileActivityData(id, { mapError: null })
      }
    }
  } catch (error) {
    for (const id of fitnessFileIds) {
      await database.updateFitnessFileActivityData(id, {
        mapError: ROUTE_MAP_UPDATE_ERROR
      })
    }
    throw error
  }
}
