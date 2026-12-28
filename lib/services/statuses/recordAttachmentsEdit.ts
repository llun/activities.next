import { Database } from '@/lib/database/types'
import { StatusType } from '@/lib/types/domain/status'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Records a media change a job made with `createAttachment` or
 * `deleteAttachmentsByIds` as an edit of the note: a revision with the earlier
 * media, and a later `updatedAt`. Call it before queueing the Update. Those
 * writes leave `updatedAt` alone, and Mastodon ignores the media of an Update
 * whose `updated` is not newer than the version it has.
 * Call it on the same condition as the Update.
 *
 * Never throws: the media is on the post already, and the caller still has its
 * Update to queue.
 */
export const recordAttachmentsEdit = async ({
  database,
  statusId,
  addedAttachmentIds,
  removedAttachmentIds = [],
  editKey,
  changedEarlier = false
}: {
  database: Database
  statusId: string
  addedAttachmentIds: string[]
  removedAttachmentIds?: string[]
  // The same on a retry of the job, so that it adds no second revision.
  editKey: string
  // A run that stopped before it could record its change left this one to do it.
  changedEarlier?: boolean
}): Promise<void> => {
  try {
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status || status.type !== StatusType.enum.Note) return

    const currentIds = status.attachments.map(({ id }) => id)
    const changed =
      changedEarlier ||
      addedAttachmentIds.some((id) => currentIds.includes(id)) ||
      removedAttachmentIds.some((id) => !currentIds.includes(id))
    if (!changed) return

    await database.appendStatusHistory({
      statusId,
      editKey,
      revisions: [
        {
          text: status.text,
          summary: status.summary ?? null,
          sensitive: status.sensitive ?? false,
          // Worked out from the current ones, not from a copy the job read
          // earlier: another job may have changed the note in between. No route
          // map, not even the current one: the history is as public as the
          // post, and the owner may hide that route later.
          attachments: status.attachments.filter(
            ({ id, isRouteMap }) =>
              !isRouteMap &&
              !addedAttachmentIds.includes(id) &&
              !removedAttachmentIds.includes(id)
          ),
          pollOptions: null,
          supersededAt: Date.now()
        }
      ]
    })
  } catch (error) {
    logger.error({
      message: 'Failed to record a media change as an edit',
      statusId,
      err: toLoggableError(error)
    })
  }
}
