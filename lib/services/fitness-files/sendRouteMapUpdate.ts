import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { hasRemoteInteraction } from '@/lib/services/federation/statusDelivery'
import { getQueue } from '@/lib/services/queue'
import { recordAttachmentsEdit } from '@/lib/services/statuses/recordAttachmentsEdit'
import { StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'

/**
 * The file's `mapError` while the map is right here but its Update could not
 * be queued. The post offers its owner the map retry for it, and that run
 * sends the Update even when it finds no map left to change.
 */
export const ROUTE_MAP_UPDATE_ERROR =
  'Other servers may still show the previous route map'

/**
 * Tells other servers that a job changed a post's route map: the old one can
 * show a route the owner has since hidden.
 *
 * Skipped, with its edit revision, for a post an import created without
 * sending it (`createdUnsent`), unless someone on another server answered it:
 * an Update would publish the post there. A post from before the marker counts
 * as sent.
 */
export const sendRouteMapUpdate = async ({
  database,
  actorId,
  statusId,
  fitnessFileId,
  addedAttachmentIds,
  removedAttachmentIds,
  messageId
}: {
  database: Database
  actorId: string
  statusId: string
  fitnessFileId: string
  addedAttachmentIds: string[]
  removedAttachmentIds?: string[]
  messageId: string
}): Promise<void> => {
  try {
    // Read now, not when the job started: an edit of the owner's may have sent
    // the post meanwhile.
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status || status.type !== StatusType.enum.Note) return
    if (
      status.createdUnsent &&
      !(await hasRemoteInteraction({ database, statusId, actorId }))
    ) {
      return
    }

    const updateId = getHashFromString(
      `${statusId}:${messageId}:send-update-note:fitness-map`
    )
    await recordAttachmentsEdit({
      database,
      statusId,
      addedAttachmentIds,
      removedAttachmentIds,
      editKey: updateId
    })
    await getQueue().publish({
      id: updateId,
      name: SEND_UPDATE_NOTE_JOB_NAME,
      data: { actorId, statusId }
    })
  } catch (error) {
    await database.updateFitnessFileActivityData(fitnessFileId, {
      mapError: ROUTE_MAP_UPDATE_ERROR
    })
    throw error
  }
}
