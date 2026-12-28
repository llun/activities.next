import {
  ACCEPTED_FILE_TYPES,
  MAX_HEIGHT,
  MAX_WIDTH
} from '@/lib/services/medias/constants'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import { extractVideoPoster } from '@/lib/utils/extractVideoPoster'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { resizeImage } from '@/lib/utils/resizeImage'

const MEDIA_TYPE = 'upload'

/** A file that takes longer counts as unreadable: nothing is sent meanwhile. */
export const PREPARE_TIMEOUT_MS = 60_000

const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), PREPARE_TIMEOUT_MS)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

export interface PrepareComposerMediaFilesOptions {
  /** Resolved `media.maxFileSize`, checked after resizing. */
  maxMediaFileSize: number
  /** Slots left in the composer. */
  maxAttachments: number
}

export interface PrepareComposerMediaFilesResult {
  attachments: PostBoxAttachment[]
  /** Files over the size limit, after resizing. */
  oversizeFileNames: string[]
  /** Files whose type the composer cannot attach (e.g. HEIC). */
  unsupportedFileNames: string[]
  /** Files that did not fit the remaining attachment slots. */
  overLimitFileNames: string[]
  /** Files that could not be read. */
  failedFileNames: string[]
}

/**
 * Turns picked or shared files into composer attachments: type filter, slot
 * cap, video poster, resize, and the size check. Shared by the media picker and
 * the Web Share Target intake so both apply the same limits.
 */
export const prepareComposerMediaFiles = async (
  files: File[],
  options: PrepareComposerMediaFilesOptions
): Promise<PrepareComposerMediaFilesResult> => {
  const unsupportedFileNames: string[] = []
  const supported: File[] = []
  for (const file of files) {
    if (ACCEPTED_FILE_TYPES.includes(file.type)) supported.push(file)
    else unsupportedFileNames.push(file.name)
  }

  const slots = Math.max(0, options.maxAttachments)
  const accepted = supported.slice(0, slots)
  const overLimitFileNames = supported.slice(accepted.length).map((f) => f.name)
  const oversizeFileNames: string[] = []
  const failedFileNames: string[] = []

  const attachments = (
    await Promise.all(
      accepted.map(async (targetFile): Promise<PostBoxAttachment | null> => {
        let previewUrl = ''
        let posterUrl: string | undefined
        let posterFile: File | undefined
        try {
          previewUrl = URL.createObjectURL(targetFile)
          if (targetFile.type.startsWith('video')) {
            const extracted = await extractVideoPoster(targetFile)
            if (extracted) {
              posterFile = extracted
              posterUrl = URL.createObjectURL(extracted)
            }
          }

          const tempId = crypto.randomUUID()
          const file = await withTimeout(
            resizeImage(targetFile, MAX_WIDTH, MAX_HEIGHT, {
              keepMetadata: true
            })
          )
          // The upload endpoint enforces the instance's resolved
          // media.maxFileSize, so reject over-cap files here rather than after
          // a full upload round trip. Checked after resizing, which is what
          // actually gets uploaded.
          if (file.size > options.maxMediaFileSize) {
            oversizeFileNames.push(targetFile.name)
            if (posterUrl?.startsWith('blob:')) {
              URL.revokeObjectURL(posterUrl)
            }
            URL.revokeObjectURL(previewUrl)
            return null
          }
          return {
            type: MEDIA_TYPE,
            id: tempId,
            mediaType: targetFile.type,
            url: previewUrl,
            posterUrl,
            posterFile,
            width: 0,
            height: 0,
            name: '',
            file
          }
        } catch {
          // Revoke the blob URL if processing fails
          if (posterUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(posterUrl)
          }
          if (previewUrl) URL.revokeObjectURL(previewUrl)
          failedFileNames.push(targetFile.name)
          return null
        }
      })
    )
  ).filter((attachment): attachment is PostBoxAttachment => attachment !== null)

  return {
    attachments,
    oversizeFileNames,
    unsupportedFileNames,
    overLimitFileNames,
    failedFileNames
  }
}

/**
 * Prepares the files and adds them to the composer. Returns what to tell about
 * those it left out, each by name.
 */
export const addComposerMediaFiles = async (
  files: File[],
  {
    getCap,
    onAddAttachment,
    ...options
  }: PrepareComposerMediaFilesOptions & {
    /** The composer's whole cap once the files are ready. */
    getCap: () => number
    /** Says whether the composer took it: another batch may have filled it. */
    onAddAttachment: (attachment: PostBoxAttachment) => boolean
  }
): Promise<string[]> => {
  const {
    attachments,
    oversizeFileNames,
    unsupportedFileNames,
    overLimitFileNames,
    failedFileNames
  } = await prepareComposerMediaFiles(files, options)
  for (const attachment of attachments) {
    if (!onAddAttachment(attachment)) {
      overLimitFileNames.push(attachment.file?.name ?? 'A file')
    }
  }

  const refused: string[] = []
  if (oversizeFileNames.length > 0) {
    refused.push(
      `${oversizeFileNames.join(', ')} ${oversizeFileNames.length === 1 ? 'is' : 'are'} larger than the ${formatFileSize(options.maxMediaFileSize)} upload limit`
    )
  }
  if (unsupportedFileNames.length > 0) {
    refused.push(
      `${unsupportedFileNames.join(', ')} ${unsupportedFileNames.length === 1 ? 'is not a supported type' : 'are not supported types'}`
    )
  }
  if (failedFileNames.length > 0) {
    refused.push(`${failedFileNames.join(', ')} could not be read`)
  }
  if (overLimitFileNames.length > 0) {
    const cap = getCap()
    refused.push(
      `${overLimitFileNames.join(', ')} ${overLimitFileNames.length === 1 ? 'was' : 'were'} left out: there is room for ${cap} ${cap === 1 ? 'attachment' : 'attachments'}`
    )
  }
  return refused
}
