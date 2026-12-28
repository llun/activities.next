import { ImagePlus } from 'lucide-react'
import { FC, Ref, SyntheticEvent, useImperativeHandle, useRef } from 'react'

import { useInstanceLimits } from '@/lib/components/instance-limits'
import { Button } from '@/lib/components/ui/button'
import {
  ACCEPTED_FILE_TYPES,
  ACCEPTED_IMAGE_TYPES
} from '@/lib/services/medias/constants'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import { formatFileSize } from '@/lib/utils/formatFileSize'

import { prepareComposerMediaFiles } from './prepareComposerMediaFiles'

export interface UploadMediaButtonHandle {
  /**
   * Adds files as if they were picked with the button: what pasting and
   * dropping call, so every check and message is the button's own. `notice`
   * is something to tell along with them, which would otherwise be replaced.
   */
  addFiles: (files: File[], notice?: string) => void
}

interface Props {
  ref?: Ref<UploadMediaButtonHandle>
  isMediaUploadEnabled?: boolean
  /** Disables picking, e.g. while the post is submitting. */
  disabled?: boolean
  /**
   * Short explanation shown as the control's label/title when media is
   * unavailable for the current reply target (e.g. a Bluesky reply).
   */
  disabledReason?: string
  attachments?: PostBoxAttachment[]
  /**
   * Original file names by attachment id. Once an upload finishes the
   * attachment drops its `file` and its `name` becomes the alt text, so the
   * names of files already picked can only be matched from here.
   */
  fileNames?: Record<string, string>
  /** Says whether the composer took it: another batch may have filled it. */
  onAddAttachment: (attachment: PostBoxAttachment) => boolean
  onDuplicateError: () => void
  /** Reports every file rejected before upload (currently: over the size cap). */
  onFilesRejected?: (message: string) => void
  onUploadStart: () => void
  /**
   * Gets each batch that is being prepared, settled once its files are in the
   * composer: a send must wait for it.
   */
  onPreparing?: (work: Promise<void>) => void
  /**
   * Overrides the picker's slot cap. The composer passes
   * `maxMediaAttachments - 1` while a workout file is attached, because the
   * route map the fitness job adds takes the last slot.
   */
  maxAttachments?: number
  /** Only images may be picked (a Bluesky reply takes no other media). */
  imagesOnly?: boolean
}

export const UploadMediaButton: FC<Props> = ({
  ref,
  isMediaUploadEnabled,
  disabled = false,
  disabledReason,
  attachments = [],
  fileNames = {},
  onAddAttachment,
  onDuplicateError,
  onFilesRejected,
  onUploadStart,
  onPreparing,
  maxAttachments,
  imagesOnly = false
}) => {
  const { maxMediaFileSize, maxMediaAttachments } = useInstanceLimits()
  const attachmentCap = maxAttachments ?? maxMediaAttachments
  // A batch may end after a workout took a slot.
  const attachmentCapRef = useRef(attachmentCap)
  attachmentCapRef.current = attachmentCap
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onOpenFile = () => {
    const input = fileInputRef.current
    if (!input || disabled) return
    input.click()
  }
  const isDisabled = disabled || Boolean(disabledReason)
  const addFiles = (pickedFiles: File[], notice?: string) => {
    // No button, nothing to add files with.
    if (!isMediaUploadEnabled || isDisabled) return
    const notImageNames = imagesOnly
      ? pickedFiles
          .filter((file) => !file.type.toLowerCase().startsWith('image/'))
          .map((file) => file.name)
      : []
    const selectedFiles = imagesOnly
      ? pickedFiles.filter((file) =>
          file.type.toLowerCase().startsWith('image/')
        )
      : pickedFiles

    if (!pickedFiles.length) return

    onUploadStart()

    const report = (messages: (string | null | undefined)[]) => {
      const said = [notice, ...messages].filter((message) => message)
      if (said.length > 0) onFilesRejected?.(said.join('. '))
    }
    const notImageMessage =
      notImageNames.length > 0
        ? `${notImageNames.join(', ')} ${notImageNames.length === 1 ? 'is not an image' : 'are not images'}: a Bluesky reply takes images only`
        : null
    if (!selectedFiles.length) {
      report([notImageMessage])
      return
    }

    // The instance's resolved posts.maxMediaAttachments, not a build-time
    // constant, so raising the admin setting raises the picker with it. The
    // composer lowers it by one while a workout file is attached.
    const availableSlots = attachmentCap - attachments.length
    if (availableSlots <= 0) {
      // Only a paste or a drop gets here: the button is disabled by now.
      report([
        `No room for more media (${attachments.length}/${attachmentCap})`
      ])
      return
    }

    const filteredFiles = selectedFiles.filter((file) => {
      return !attachments.some(
        (attachment) =>
          (attachment.file?.name ??
            fileNames[attachment.id] ??
            attachment.name) === file.name
      )
    })

    if (filteredFiles.length !== selectedFiles.length) {
      onDuplicateError()
    }

    const prepareAndAdd = async () => {
      const {
        attachments: processedAttachments,
        oversizeFileNames,
        unsupportedFileNames,
        overLimitFileNames,
        failedFileNames
      } = await prepareComposerMediaFiles(filteredFiles, {
        maxMediaFileSize,
        maxAttachments: availableSlots
      })
      for (const attachment of processedAttachments) {
        if (!onAddAttachment(attachment)) {
          overLimitFileNames.push(attachment.file?.name ?? 'A file')
        }
      }

      const rejected: string[] = notImageMessage ? [notImageMessage] : []
      if (oversizeFileNames.length > 0) {
        rejected.push(
          `${oversizeFileNames.join(', ')} ${oversizeFileNames.length === 1 ? 'is' : 'are'} larger than the ${formatFileSize(maxMediaFileSize)} upload limit`
        )
      }
      if (unsupportedFileNames.length > 0) {
        rejected.push(
          `${unsupportedFileNames.join(', ')} ${unsupportedFileNames.length === 1 ? 'is not a supported type' : 'are not supported types'}`
        )
      }
      if (failedFileNames.length > 0) {
        rejected.push(`${failedFileNames.join(', ')} could not be read`)
      }
      if (overLimitFileNames.length > 0) {
        const cap = attachmentCapRef.current
        rejected.push(
          `${overLimitFileNames.join(', ')} ${overLimitFileNames.length === 1 ? 'was' : 'were'} left out: there is room for ${cap} ${cap === 1 ? 'attachment' : 'attachments'}`
        )
      }
      report(rejected)
    }

    const work = prepareAndAdd()
    onPreparing?.(work)
  }

  const onSelectFile = (event: SyntheticEvent<HTMLInputElement, Event>) => {
    // Copy the (live) FileList first, then clear the input so picking the same
    // file again still fires `change`, whatever becomes of this pick.
    const input = event.currentTarget
    const pickedFiles = input.files ? Array.from(input.files) : []
    input.value = ''
    addFiles(pickedFiles)
  }

  useImperativeHandle(ref, () => ({ addFiles }))

  if (!isMediaUploadEnabled) {
    return null
  }

  const label = disabledReason
    ? `Add media (${disabledReason})`
    : `Add media (${attachments.length}/${attachmentCap})`

  return (
    <>
      <input
        ref={fileInputRef}
        name="file"
        type="file"
        multiple
        accept={(imagesOnly ? ACCEPTED_IMAGE_TYPES : ACCEPTED_FILE_TYPES).join(
          ','
        )}
        className="hidden"
        disabled={isDisabled}
        onChange={onSelectFile}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onOpenFile}
        disabled={isDisabled || attachments.length >= attachmentCap}
        className="size-10 text-muted-foreground hover:text-foreground md:size-8"
        aria-label={label}
        title={disabledReason ?? label}
      >
        <ImagePlus className="size-4" />
      </Button>
    </>
  )
}
