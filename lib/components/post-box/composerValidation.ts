import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import type { EditableStatus } from '@/lib/types/domain/status'
import { isBlueskyStatus } from '@/lib/types/domain/statusHelpers'
import { getEditableText } from '@/lib/utils/text/storedHtmlToMarkdown'
import { blueskyStatusHtmlToRecordText } from '@/lib/utils/text/storedHtmlToPlainText'

import {
  areAttachmentIdsEqualInOrder,
  getChangedAttachmentDescriptions,
  getEditableStatusAttachments,
  getPreservedStatusAttachments
} from './composerAttachments'

// A post stored as HTML (a poll, an imported post) opens as Markdown, not as
// its markup. `host` is this server's: a mention of a local account stays
// `@user`. A Bluesky post opens as its record's own text, the only form
// Bluesky edits (without the links this server adds for a quote or card).
export const getEditableStatusText = (
  status: EditableStatus,
  host?: string
): string =>
  isBlueskyStatus(status)
    ? blueskyStatusHtmlToRecordText(status.text)
    : getEditableText(status, { localHost: host })

export const isWithinLengthLimit = (
  value: string,
  maxLength: number,
  countLength: (text: string) => number = (text) => text.length
): boolean => countLength(value) <= maxLength

export const hasNewPostContent = (
  value: string,
  extension: {
    attachments: Pick<PostBoxAttachment, 'id'>[]
    fitnessFile?: unknown
  },
  maxLength: number,
  countLength?: (text: string) => number
): boolean =>
  isWithinLengthLimit(value, maxLength, countLength) &&
  (value.trim().length > 0 ||
    extension.attachments.length > 0 ||
    Boolean(extension.fitnessFile))

export const hasEditPostContent = (
  status: EditableStatus,
  value: string,
  extension: { attachments: Pick<PostBoxAttachment, 'id'>[] },
  maxLength: number
): boolean =>
  isWithinLengthLimit(value, maxLength) &&
  (value.trim().length > 0 ||
    extension.attachments.length > 0 ||
    getPreservedStatusAttachments(status.attachments).length > 0)

export interface EditDirtyOptions {
  editStatus?: EditableStatus | null
  value: string
  contentWarning?: string
  contentWarningVisible?: boolean
  attachments: Pick<PostBoxAttachment, 'id' | 'name'>[]
  /** This server's host, for the edit baseline's local mentions. */
  host?: string
  /** Post options' language and sensitive media; unset is unchanged. */
  language?: string
  sensitive?: boolean
}

export const isEditDirty = ({
  editStatus,
  value,
  contentWarning = '',
  contentWarningVisible = false,
  attachments,
  host,
  language,
  sensitive
}: EditDirtyOptions): boolean => {
  if (!editStatus) return false
  const resolvedContentWarning = contentWarningVisible ? contentWarning : ''
  const originalSummary = editStatus.summary ?? ''
  return (
    value !== getEditableStatusText(editStatus, host) ||
    resolvedContentWarning !== originalSummary ||
    !areAttachmentIdsEqualInOrder(
      attachments,
      getEditableStatusAttachments(editStatus)
    ) ||
    getChangedAttachmentDescriptions(
      attachments,
      getEditableStatusAttachments(editStatus)
    ).length > 0 ||
    (language !== undefined &&
      language !== (editStatus.language ?? undefined)) ||
    (sensitive !== undefined && sensitive !== (editStatus.sensitive ?? false))
  )
}

export interface EditSubmittableOptions extends EditDirtyOptions {
  maxLength: number
}

export const isEditSubmittable = (options: EditSubmittableOptions): boolean => {
  if (!options.editStatus) return false
  return (
    isEditDirty(options) &&
    hasEditPostContent(
      options.editStatus,
      options.value,
      { attachments: options.attachments },
      options.maxLength
    )
  )
}
