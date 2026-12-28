import { Database } from '@/lib/database/types'
import { Attachment } from '@/lib/types/domain/attachment'
import { StatusType } from '@/lib/types/domain/status'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Records a media change a job made with `createAttachment` or
 * `deleteAttachmentsByIds` as an edit of the note: a revision with the earlier
 * media, and a later `updatedAt`. Call it before queueing the Update. Those
 * writes leave `updatedAt` alone, and Mastodon ignores the media of an Update
 * whose `updated` is not newer than the version it has.
 * Only for a note whose Create went out, the same condition as the Update.
 *
 * Never throws: the media is on the post already, and the caller still has its
 * Update to queue.
 */
export const recordAttachmentsEdit = async ({
  database,
  statusId,
  previousAttachments,
  omittedAttachmentIds = [],
  editKey
}: {
  database: Database
  statusId: string
  // The note's attachments from just before the change.
  previousAttachments: Attachment[]
  // Earlier attachments the public revision must not show.
  omittedAttachmentIds?: string[]
  // The same on a retry of the job, so that it adds no second revision.
  editKey: string
}): Promise<void> => {
  try {
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status || status.type !== StatusType.enum.Note) return

    const getIds = (attachments: Attachment[]) =>
      attachments
        .map((attachment) => attachment.id)
        .sort()
        .join()
    if (getIds(previousAttachments) === getIds(status.attachments)) return

    await database.appendStatusHistory({
      statusId,
      editKey,
      revisions: [
        {
          text: status.text,
          summary: status.summary ?? null,
          sensitive: status.sensitive ?? false,
          attachments: previousAttachments.filter(
            (attachment) => !omittedAttachmentIds.includes(attachment.id)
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
