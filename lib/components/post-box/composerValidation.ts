import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import type { EditableStatus } from '@/lib/types/domain/status'
import { getEditableText } from '@/lib/utils/text/storedHtmlToPlainText'

import {
  areAttachmentIdsEqualInOrder,
  getChangedAttachmentDescriptions,
  getEditableStatusAttachments,
  getPreservedStatusAttachments
} from './composerAttachments'

// A poll or an HTML-stored post opens as plain text, not as its markup.
export const getEditableStatusText = (status: EditableStatus): string =>
  getEditableText(status)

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
}

export const isEditDirty = ({
  editStatus,
  value,
  contentWarning = '',
  contentWarningVisible = false,
  attachments
}: EditDirtyOptions): boolean => {
  if (!editStatus) return false
  const resolvedContentWarning = contentWarningVisible ? contentWarning : ''
  const originalSummary = editStatus.summary ?? ''
  return (
    value !== getEditableStatusText(editStatus) ||
    resolvedContentWarning !== originalSummary ||
    !areAttachmentIdsEqualInOrder(
      attachments,
      getEditableStatusAttachments(editStatus)
    ) ||
    getChangedAttachmentDescriptions(
      attachments,
      getEditableStatusAttachments(editStatus)
    ).length > 0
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
