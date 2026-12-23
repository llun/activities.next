import { z } from 'zod'

import {
  IUCN_CATEGORIES,
  MEDIA_LOOKUP_STATUSES,
  MEDIA_PLACE_NAME_SOURCES,
  MEDIA_PLACE_PRECISIONS,
  MEDIA_SUBJECT_CATEGORIES
} from '@/lib/types/database/gallery'
import { Actor } from '@/lib/types/domain/actor'

import { ACCEPTED_FILE_TYPES, MAX_MEDIA_DESCRIPTION_LENGTH } from './constants'
import type { ImageOutputFormat } from './imageOutputFormat'

const FILE_TYPE_ERROR_MESSAGE = `Only ${ACCEPTED_FILE_TYPES.join(',')} are accepted`

// Deliberately no size constraint: the upload cap is the `media.maxFileSize`
// server setting, which resolves env -> database -> default and therefore needs
// an async database read a Zod refine cannot do. Every handler that accepts an
// upload checks it with `exceedsMaxMediaUploadSize` from ./uploadSizeLimit.
export const FileSchema = z
  // Enforce a real File first — z.custom with no guard accepts anything, so a
  // crafted JSON object like { type: 'image/png' } would otherwise satisfy the
  // refine below and crash later when File methods (arrayBuffer) are called.
  .custom<File>((value) => value instanceof File, 'Expected a file upload')
  .refine(
    (file) => ACCEPTED_FILE_TYPES.includes(file.type),
    FILE_TYPE_ERROR_MESSAGE
  )
export type FileSchema = z.infer<typeof FileSchema>

// Mastodon's `focus` parameter: two comma-delimited floats "x,y", each in
// [-1.0, 1.0]. Parses the wire string into the stored { x, y } shape and rejects
// malformed input (wrong arity, non-numeric, or out of range) so routes can
// return 422. See https://docs.joinmastodon.org/methods/media/#focal-points
export const FocusSchema = z
  .string()
  .transform((value) => value.split(','))
  .refine(
    (parts) =>
      parts.length === 2 &&
      parts.every((part) => {
        // Reject empty/whitespace axes — Number('') is 0, which would otherwise
        // sneak "0.5," through as { x: 0.5, y: 0 }.
        if (part.trim() === '') return false
        const value = Number(part)
        return Number.isFinite(value) && value >= -1 && value <= 1
      }),
    'Focus must be two comma-separated floats in the range -1.0 to 1.0'
  )
  .transform((parts) => ({ x: Number(parts[0]), y: Number(parts[1]) }))
export type FocusSchema = z.infer<typeof FocusSchema>

export const MediaSchema = z.object({
  file: FileSchema,
  thumbnail: FileSchema.optional(),
  // Mastodon's alt-text limit. The column is `text`, so this cap is API
  // compatibility, not a storage constraint. Empty/whitespace-only alt text is
  // normalised to null so the upload path clears the description the same way
  // the update path (UpdateMediaRequest) does. `.optional()` stays OUTERMOST so
  // an omitted field remains an optional key (callers construct MediaSchema
  // values without a description); a present-but-blank value becomes null.
  description: z
    .string()
    .max(MAX_MEDIA_DESCRIPTION_LENGTH)
    .nullable()
    .transform((value) => (value && value.trim() ? value : null))
    .optional(),
  focus: FocusSchema.optional()
})
export type MediaSchema = z.infer<typeof MediaSchema>

const MediaMeta = z.object({
  width: z.number(),
  height: z.number(),
  size: z.string().regex(/^\d+x\d+$/),
  aspect: z.number(),
  // Frame count of an animated image. Omitted for a still, so the client can
  // tell an animated WebP (which the photo editor refuses) from a still one.
  pages: z.number().optional()
})
type MediaMeta = z.infer<typeof MediaMeta>

// Mastodon MediaAttachment `type` values. We currently produce image/video/
// audio from stored mime types and fall back to `unknown`; `gifv` is part of the
// Mastodon vocabulary but is not generated here (we don't transcode GIFs).
// https://docs.joinmastodon.org/entities/MediaAttachment/#type
export const MediaType = z.enum(['image', 'gifv', 'video', 'audio', 'unknown'])
export type MediaType = z.infer<typeof MediaType>

const MediaGearEntity = z.object({ id: z.string(), name: z.string() })

// The non-Mastodon `details` extension on the owner's own media entity. It
// carries the stored coordinates exactly as saved, so it is only ever built for
// the media's owner — `GET /api/v1/gallery/media/:mediaId/details` is the
// public-safe projection and never returns this shape.
export const MediaDetailsEntity = z.object({
  subject: z
    .object({
      name: z.string().nullable(),
      scientificName: z.string().nullable(),
      category: z.enum(MEDIA_SUBJECT_CATEGORIES).nullable(),
      taxonKey: z.string().nullable(),
      // GBIF rank, upper case; null unless the lookup resolved and confirmed a taxon.
      taxonRank: z.string().nullable().optional(),
      // Kingdom to family names, once the lookup resolved the taxon.
      taxonPath: z.array(z.string()).nullable(),
      iucnCategory: z.enum(IUCN_CATEGORIES).nullable(),
      // Derived: `unchecked` while a species-like subject's place is withheld
      // for want of a lookup that cleared it.
      threatStatus: z.enum(['threatened', 'not-threatened', 'unchecked']),
      lookupStatus: z.enum(MEDIA_LOOKUP_STATUSES).nullable(),
      // When the status was last written (ISO 8601), so an open dialog can
      // tell a `pending` lookup has gone stale without reading it again.
      lookupAt: z.string().nullable(),
      // `pending` for longer than a lookup should take: the owner may Retry.
      lookupStale: z.boolean()
    })
    .nullable(),
  takenAt: z.string().nullable(),
  camera: MediaGearEntity.nullable(),
  lens: MediaGearEntity.nullable(),
  exposure: z
    .object({
      focalLengthMm: z.number().nullable(),
      aperture: z.number().nullable(),
      exposureTime: z.string().nullable(),
      iso: z.number().nullable()
    })
    .nullable(),
  place: z
    .object({
      name: z.string().nullable(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
      precision: z.enum(MEDIA_PLACE_PRECISIONS).nullable(),
      countryCode: z.string().nullable(),
      nameSource: z.enum(MEDIA_PLACE_NAME_SOURCES).nullable(),
      lookupStatus: z.enum(MEDIA_LOOKUP_STATUSES).nullable(),
      // When the status was last written (ISO 8601), so an open dialog can
      // tell a `pending` lookup has gone stale without reading it again.
      lookupAt: z.string().nullable(),
      // `pending` for longer than a lookup should take: the owner may Retry.
      lookupStale: z.boolean()
    })
    .nullable(),
  inGallery: z.boolean(),
  // The vision model's candidates; owner-only, never applied by themselves.
  subjectSuggestions: z
    .object({
      model: z.string(),
      generatedAt: z.string(),
      checkedAgainst: z.literal('gbif').nullable(),
      candidates: z.array(
        z.object({
          name: z.string(),
          scientificName: z.string().nullable(),
          category: z.enum(MEDIA_SUBJECT_CATEGORIES),
          confidence: z.number(),
          taxonKey: z.string().nullable(),
          rank: z.string().nullable(),
          taxonPath: z.array(z.string()),
          // False when GBIF has no record of it in `context.countryCode`.
          recordedInCountry: z.boolean().nullable().optional()
        })
      ),
      group: z.enum(MEDIA_SUBJECT_CATEGORIES).nullable(),
      // The country and month the model was told; absent on older rows.
      context: z
        .object({
          countryCode: z.string().nullable(),
          month: z.number().nullable()
        })
        .nullable()
        .optional()
    })
    .nullable(),
  // The photo edit state: `version` is the optimistic version the edit routes
  // take as `base_version`; `editedAt` (ISO 8601) is null when the photo shows
  // the file it was uploaded as. Optional so older clients and fixtures stay
  // valid.
  edit: z
    .object({
      version: z.number(),
      editedAt: z.string().nullable()
    })
    .optional()
})
export type MediaDetailsEntity = z.infer<typeof MediaDetailsEntity>

export const MediaStorageSaveFileOutput = z.object({
  id: z.string(),
  type: MediaType,
  mime_type: z.string(),
  url: z.string().url(),
  preview_url: z.string().url().nullish(),
  text_url: z.string().url().nullish(),
  remote_url: z.string().url().nullish(),
  preview_remote_url: z.string().url().nullish(),
  meta: z.object({
    original: MediaMeta,
    small: MediaMeta.optional(),
    focus: z.object({ x: z.number(), y: z.number() }).optional()
  }),
  // Alt text. Mastodon serialises "no description" as null, never ''.
  description: z.string().nullable(),
  // BlurHash placeholder for image and video preview frames.
  blurhash: z.string().nullable(),
  // Owner-only extension; see MediaDetailsEntity.
  details: MediaDetailsEntity.optional()
})
export type MediaStorageSaveFileOutput = z.infer<
  typeof MediaStorageSaveFileOutput
>

// A stored object is handed to the files route as a STREAM, never a buffer:
// `GET /api/v1/files/...` is unauthenticated, and buffering let anyone make the
// server hold a whole object (up to `media.maxFileSize`, 1 GiB at the ceiling)
// in memory per request.
export const MediaStorageGetFileOutput = z.object({
  type: z.literal('stream'),
  stream: z.instanceof(ReadableStream),
  contentType: z.string(),
  contentLength: z.number().int().nonnegative().nullable()
})
export type MediaStorageGetFileOutput = z.infer<
  typeof MediaStorageGetFileOutput
>

export const MediaStorageGetRedirectOutput = z.object({
  type: z.literal('redirect'),
  redirectUrl: z.string().url()
})
export type MediaStorageGetRedirectOutput = z.infer<
  typeof MediaStorageGetRedirectOutput
>

export const PresigedMediaInput = z.object({
  fileName: z.string(),
  checksum: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .transform((value) => value.toLowerCase()),
  width: z.number(),
  height: z.number(),
  contentType: z
    .string()
    .refine(
      (value) => ACCEPTED_FILE_TYPES.includes(value),
      FILE_TYPE_ERROR_MESSAGE
    ),
  // As with FileSchema above, the cap itself is checked against the resolved
  // `media.maxFileSize` in the presigned route; the schema only requires a
  // non-negative byte count.
  size: z.number().nonnegative()
})
export type PresigedMediaInput = z.infer<typeof PresigedMediaInput>

export const PresignedUrlOutput = z.object({
  url: z.string().url(),
  saveFileOutput: MediaStorageSaveFileOutput,
  headers: z.record(z.string(), z.string()).optional()
})
export type PresignedUrlOutput = z.infer<typeof PresignedUrlOutput>

// A processed thumbnail ready to persist on an existing media row. Mirrors the
// `thumbnail` shape `createMedia`/`updateMedia` accept.
export interface ThumbnailStorageOutput {
  path: string
  bytes: number
  mimeType: string
  metaData: { width: number; height: number }
  blurhash?: string | null
}

// A processed image stored WITHOUT a `medias` row, so the caller owns the
// reference and decides where the path is recorded. `mimeType` is the type
// actually written, unlike `medias.original.mimeType`, which records the type of
// the file that was uploaded rather than the encoding it was stored as.
export interface ImageRenditionOutput {
  path: string
  /** Absolute URL the stored rendition is served from. */
  url: string
  bytes: number
  mimeType: string
  metaData: { width: number; height: number }
}

// A render of a photo edit, stored under the storage root as WebP with no
// EXIF and no `medias` row of its own: the edit records the path. Both drivers
// answer the same shape.
export interface EditedImageStorageOutput {
  path: string
  /** Bytes of the stored file. */
  bytes: number
  /** The type actually written: `image/webp`. */
  mimeType: string
  width: number
  height: number
  blurhash: string | null
  focus: { x: number; y: number } | null
}

export interface SaveEditedImageParams {
  actor: Actor
  buffer: Buffer
  // Kept as the focal point instead of computing one from the render.
  manualFocus?: { x: number; y: number }
}

/** A stored photo edit mask (spec §3.4): one 8-bit channel, as PNG. */
export interface MaskImageStorageOutput {
  path: string
  /** Bytes of the stored file. */
  bytes: number
  /** The type actually written: `image/png`. */
  mimeType: string
  width: number
  height: number
}

export interface SaveMaskImageParams {
  actor: Actor
  buffer: Buffer
}

export interface SaveFileOptions {
  // Build gallery details (EXIF, gear, place, inGallery). Only the user media
  // upload path sets this.
  withGalleryDetails?: boolean
  // For a picture the server drew itself (a route map): it is not looked up in
  // the list of known illegal files.
  skipUploadCheck?: boolean
}

export interface MediaStorage {
  isPresigedSupported(): boolean
  saveFile(
    actor: Actor,
    media: MediaSchema,
    options?: SaveFileOptions
  ): Promise<MediaStorageSaveFileOutput | null>
  // Processes and stores a standalone thumbnail image (used by PUT/PATCH
  // /api/v1/media/:id to replace a custom thumbnail). Enforces the account
  // storage quota (throws MediaValidationError when exceeded) and returns null
  // for non-image input.
  saveThumbnail(
    actor: Actor,
    file: File
  ): Promise<ThumbnailStorageOutput | null>
  // Processes and stores an image in a specific output format, without creating
  // a `medias` row. Used to keep a JPEG copy of a route map for mail clients
  // that cannot decode the stored WebP. Returns null for non-image input, and
  // refuses with a MediaValidationError when the account is already over its
  // storage quota — but the stored bytes are NOT added to the usage counters,
  // which are only maintained alongside `medias` rows. The caller owns the
  // returned path: nothing else references it, so store one only where the path
  // is recorded durably and deleted with whatever it belongs to.
  saveImageRendition(
    actor: Actor,
    file: File,
    format: ImageOutputFormat
  ): Promise<ImageRenditionOutput | null>
  // Stores the client's render of a photo edit (see EditedImageStorageOutput).
  // It does NOT check the quota: the edit service does, before calling it.
  saveEditedImage(
    params: SaveEditedImageParams
  ): Promise<EditedImageStorageOutput>
  // Stores a photo edit mask: the first channel of the decoded image, fitted
  // inside 1024 px, as PNG. Like saveEditedImage it does NOT check the quota.
  saveMaskImage(params: SaveMaskImageParams): Promise<MaskImageStorageOutput>
  getPresigedForSaveFileUrl(
    actor: Actor,
    media: PresigedMediaInput
  ): Promise<PresignedUrlOutput | null>
  completePresignedUpload(
    actor: Actor,
    mediaId: string
  ): Promise<MediaStorageSaveFileOutput | null>
  getFile(
    filePath: string
  ): Promise<MediaStorageGetFileOutput | MediaStorageGetRedirectOutput | null>
  deleteFile(filePath: string): Promise<boolean>
}
