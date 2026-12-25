import type { Metadata, OutputInfo, Sharp } from 'sharp'

import { MediaValidationError } from './errors'
import { readUploadImageMetadata } from './imageInput'
import { createStoredImagePipeline } from './storedImagePipeline'

/**
 * The encoding a processed image is stored as.
 *
 * Still images without real transparency are stored as baseline JPEG (4:2:0 by
 * default, 4:4:4 for route maps so thin lines stay crisp). Still images with
 * any non-opaque pixel are stored losslessly as PNG, and photo-editor masks
 * always use PNG. Multi-frame animations stay animated WebP.
 */
export type ImageOutputFormat = 'webp' | 'jpeg' | 'png'
export type JpegChromaSubsampling = '4:2:0' | '4:4:4'

export const DEFAULT_JPEG_QUALITY = 90
export const FALLBACK_JPEG_QUALITY = 85

interface ImageOutputFormatDetail {
  /** File extension, without the leading dot. */
  extension: string
  /** The type actually written — never the input file's type. */
  contentType: string
}

const IMAGE_OUTPUT_FORMAT_DETAILS: Record<
  ImageOutputFormat,
  ImageOutputFormatDetail
> = {
  webp: { extension: 'webp', contentType: 'image/webp' },
  jpeg: { extension: 'jpg', contentType: 'image/jpeg' },
  png: { extension: 'png', contentType: 'image/png' }
}

export const getImageOutputFormatDetail = (
  format: ImageOutputFormat
): ImageOutputFormatDetail => IMAGE_OUTPUT_FORMAT_DETAILS[format]

export interface ResolveImageOutputFormatOptions {
  isThumbnail?: boolean
  /** Already-validated metadata from `readUploadImageMetadata`. */
  metadata?: Metadata
}

/**
 * Picks the stored output format for an image from its decoded pixels:
 * - Animated originals (`pages > 1`, not thumbnails) stay `'webp'`.
 * - Still images with at least one non-opaque pixel become `'png'`.
 * - Everything else (including RGBA images whose alpha channel is all 255)
 *   becomes `'jpeg'`.
 */
export const resolveImageOutputFormat = async (
  input: Buffer | string,
  options: ResolveImageOutputFormatOptions = {}
): Promise<ImageOutputFormat> => {
  const { isThumbnail = false } = options
  const metadata = options.metadata ?? (await readUploadImageMetadata(input))
  if (!isThumbnail && (metadata.pages ?? 1) > 1) {
    return 'webp'
  }
  if (!metadata.hasAlpha) {
    return 'jpeg'
  }
  // A pipeline output, not `stats()`, which can resolve on a file it could not
  // decode; and the encode's own input chain, so it judges the stored pixels.
  const alpha = await createStoredImagePipeline(input)
    .extractChannel('alpha')
    .raw()
    .toBuffer()
    .catch(() => {
      throw new MediaValidationError('Uploaded image could not be processed')
    })
  return alpha.every((value) => value === 255) ? 'jpeg' : 'png'
}

export interface EncodeImageOutputOptions {
  jpegQuality?: number
  jpegChromaSubsampling?: JpegChromaSubsampling
}

/**
 * Applies the encoder for `format` to an already-resized sharp pipeline.
 *
 * Both storage backends encode through here so the settings live in one place
 * instead of drifting between local files and object storage.
 */
export const encodeImageOutput = (
  image: Sharp,
  format: ImageOutputFormat,
  options: EncodeImageOutputOptions = {}
): Sharp => {
  if (format === 'png') return image.png({ compressionLevel: 9 })

  if (format === 'jpeg') {
    return image.jpeg({
      quality: options.jpegQuality ?? DEFAULT_JPEG_QUALITY,
      // Photos use 4:2:0 so already-JPEG uploads do not bloat; route maps pass
      // 4:4:4 so thin saturated polylines over pale map tiles stay crisp.
      chromaSubsampling: options.jpegChromaSubsampling ?? '4:2:0',
      // Baseline, not progressive, so conservative decoders (including
      // Outlook desktop's Word engine) render it reliably.
      progressive: false
    })
  }

  return image.webp({ quality: 95, smartSubsample: true, nearLossless: true })
}

export interface EncodeStoredImageOptions {
  isThumbnail?: boolean
  format?: ImageOutputFormat
  jpegChromaSubsampling?: JpegChromaSubsampling
  /**
   * Uploaded byte size. If an input that is already JPEG grows at the default
   * quality, it is re-encoded once at `FALLBACK_JPEG_QUALITY`.
   */
  inputBytes?: number
  /** Already-validated metadata from `readUploadImageMetadata`. */
  metadata?: Metadata
}

export interface EncodedStoredImage {
  data: Buffer
  info: OutputInfo
  format: ImageOutputFormat
  extension: string
  contentType: string
  animated: boolean
  /** Stored displayed width (EXIF orientation applied, inside the 4000px cap). */
  width: number
  /** Stored displayed single-frame height. */
  height: number
  /** Frame count of the stored image (`1` for still outputs). */
  pages: number
  inputMetadata: Metadata
}

/**
 * Resolves the output format and encodes a stored image through the shared
 * resize/orientation pipeline so local storage, S3 sync uploads and S3
 * presigned completion produce identical bytes, types and dimensions.
 */
export const encodeStoredImage = async (
  input: Buffer | string,
  options: EncodeStoredImageOptions = {}
): Promise<EncodedStoredImage> => {
  const { isThumbnail = false, jpegChromaSubsampling, inputBytes } = options
  const inputMetadata =
    options.metadata ?? (await readUploadImageMetadata(input))
  const format =
    options.format ??
    (await resolveImageOutputFormat(input, {
      isThumbnail,
      metadata: inputMetadata
    }))
  const { extension, contentType } = getImageOutputFormatDetail(format)
  const pages = inputMetadata.pages ?? 1
  const animated = !isThumbnail && format === 'webp' && pages > 1

  const runEncode = (jpegQuality?: number) =>
    encodeImageOutput(createStoredImagePipeline(input, animated), format, {
      jpegQuality,
      jpegChromaSubsampling
    }).toBuffer({ resolveWithObject: true })

  let encoded: { data: Buffer; info: OutputInfo }
  try {
    encoded = await runEncode(DEFAULT_JPEG_QUALITY)
    const sourceBytes =
      inputBytes ?? (Buffer.isBuffer(input) ? input.length : undefined)
    if (
      format === 'jpeg' &&
      inputMetadata.format === 'jpeg' &&
      sourceBytes !== undefined &&
      encoded.data.length > sourceBytes
    ) {
      const smaller = await runEncode(FALLBACK_JPEG_QUALITY)
      if (smaller.data.length < encoded.data.length) {
        encoded = smaller
      }
    }
  } catch {
    throw new MediaValidationError('Uploaded image could not be processed')
  }

  return {
    data: encoded.data,
    info: encoded.info,
    format,
    extension,
    contentType,
    animated,
    width: encoded.info.width,
    height: encoded.info.pageHeight ?? encoded.info.height,
    pages: animated ? pages : 1,
    inputMetadata
  }
}
