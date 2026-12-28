import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { recordAttachmentsEdit } from '@/lib/services/statuses/recordAttachmentsEdit'
import { StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'

/**
 * Tells other servers that a job changed a post's route map: the old one can
 * show a route the owner has since hidden. The job sets the post's
 * `routeMapUpdateOwed` before it changes the map, and only a queued Update
 * clears it. Until then the next run sends it, and the post offers its owner
 * the map retry.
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
  changed,
  stillOwed = false,
  messageId
}: {
  database: Database
  actorId: string
  statusId: string
  addedAttachmentIds: string[]
  removedAttachmentIds?: string[]
  // This run changed the map; otherwise only an Update still owed is sent.
  changed: boolean
  // Another map of the post could not be removed yet.
  stillOwed?: boolean
  messageId: string
}): Promise<void> => {
  // Read now, not when the job started: the post may have been sent meanwhile.
  const status = await database.getStatus({ statusId, withReplies: false })
  if (status?.type !== StatusType.enum.Note) return
  if (!changed && !status.routeMapUpdateOwed) return

  let recorded = true
  if (!status.createdUnsent) {
    const updateId = getHashFromString(
      `${statusId}:${messageId}:send-update-note:fitness-map`
    )
    recorded = await recordAttachmentsEdit({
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
  }
  // Without a newer edit time, Mastodon keeps the old map: still owed.
  if (recorded && !stillOwed) {
    await database.setStatusRouteMapUpdateOwed({
      statusId,
      owed: false,
      // Sent since the read above, perhaps with the old map: still owed then.
      onlyWhileUnsent: status.createdUnsent
    })
  }
}
