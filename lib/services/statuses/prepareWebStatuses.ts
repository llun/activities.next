import { getConfig } from '@/lib/config'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'

const prepareNoteOrPollForWeb = <T extends StatusNote | StatusPoll>(
  status: T,
  host?: string
): T => {
  const resolvedHost = host ?? getConfig()?.host ?? status.actor?.domain ?? ''
  const isLocalActor = Boolean(status.isLocalActor)
  const tags = status.tags ?? []

  const sanitizedHtml =
    status.sanitizedHtml !== undefined
      ? status.sanitizedHtml
      : processStatusTextContent(resolvedHost, status.text, tags, isLocalActor)

  // Test doubles and partially built statuses can omit edits or replies.
  const edits = status.edits?.map((edit) =>
    edit.sanitizedHtml !== undefined
      ? edit
      : {
          ...edit,
          sanitizedHtml:
            edit.textAvailable !== false && edit.text.trim().length > 0
              ? processStatusTextContent(
                  resolvedHost,
                  edit.text,
                  tags,
                  isLocalActor
                )
              : ''
        }
  )

  const replies =
    status.replies && status.replies.length > 0
      ? status.replies.map((reply) =>
          prepareStatusForWeb(reply as unknown as Status, host)
        )
      : status.replies

  return {
    ...status,
    sanitizedHtml,
    edits,
    replies
  }
}

/**
 * Populate server-rendered `sanitizedHtml` on a domain `Status` (and its
 * nested `originalStatus`, `edits`, and `replies`) before crossing the web
 * RSC or web-API boundary. Kept out of `lib/database` so background workers,
 * federation inbox handlers, and non-web callers do not pay markdown/HTML
 * sanitization cost on every hydrated row.
 */
export const prepareStatusForWeb = <T extends Status>(
  status: T,
  host?: string
): T => {
  if (status.type === StatusType.enum.Announce) {
    return {
      ...status,
      originalStatus: prepareStatusForWeb(status.originalStatus, host)
    } as T
  }
  return prepareNoteOrPollForWeb(status, host) as T
}

export const prepareStatusesForWeb = <T extends Status>(
  statuses: T[],
  host?: string
): T[] => statuses.map((status) => prepareStatusForWeb(status, host))
