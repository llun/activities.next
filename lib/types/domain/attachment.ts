import { z } from 'zod'

import { Document } from '@/lib/types/activitypub/objects'
import * as Mastodon from '@/lib/types/mastodon'
import { BlueskyLabel } from '@/lib/utils/blueskyLabels'

const FITNESS_FILE_EXTENSIONS = ['.fit', '.gpx', '.tcx']
const FITNESS_MEDIA_TYPES = [
  'application/vnd.ant.fit',
  'application/fit',
  'application/gpx+xml',
  'application/tcx+xml',
  'application/vnd.garmin.tcx+xml'
]
const FITNESS_MEDIA_TYPE_PATTERN = /(?:^|[./+-])(fit|gpx|tcx)(?:$|[./+-])/i
const FITNESS_FILE_PATH_SEGMENT = '/api/v1/fitness-files/'

export const UploadedAttachment = z.object({
  type: z.literal('upload'),
  id: z.string(),
  mediaType: z.string(),
  url: z.string(),
  width: z.number(),
  height: z.number(),
  // Frame count of an animated image; omitted for a still.
  pages: z.number().optional(),
  posterUrl: z.string().optional(),
  name: z.string().optional()
})

export type UploadedAttachment = z.infer<typeof UploadedAttachment>

export const PostBoxAttachment = UploadedAttachment.extend({
  isLoading: z.boolean().optional(),
  file: z.custom<File>().optional(),
  posterFile: z.custom<File>().optional()
})

export type PostBoxAttachment = z.infer<typeof PostBoxAttachment>

export const PlaybackType = z.enum(['gifv', 'video', 'unknown'])
export type PlaybackType = z.infer<typeof PlaybackType>

// The HLS playlist a Bluesky video's `video#view` carries, stored as the
// attachment's url with its thumbnail. No `<video src>` here plays it: the web
// UI shows the thumbnail, a post's with a play mark linking to the post on
// Bluesky. Mastodon API clients get it as a video, since their players
// handle HLS.
export const BLUESKY_VIDEO_MEDIA_TYPE = 'application/vnd.apple.mpegurl'

export const Attachment = z.object({
  id: z.string(),
  actorId: z.string(),
  statusId: z.string(),
  type: z.literal('Document'),
  mediaType: z.string(),
  url: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
  // Frame count of an animated image; omitted for a still.
  pages: z.number().optional(),
  name: z.string(),
  mediaId: z.string().nullable().optional(),
  blurhash: z.string().nullish(),
  focus: z.object({ x: z.number(), y: z.number() }).nullish(),
  thumbnailUrl: z.string().nullish(),
  playbackType: PlaybackType.nullish(),
  // The route map a fitness job rendered for the status. The name is only its
  // alt text; this is what marks it. Never serialised for clients or peers.
  isRouteMap: z.boolean().optional(),
  // The post's moderation inputs, read with media-grid rows (Media tab,
  // Gallery) so the client decides covers per viewer. Never set on a status's
  // own attachments; the Mastodon and ActivityPub serialisers leave them out.
  statusSensitive: z.boolean().optional(),
  statusBlueskyLabels: BlueskyLabel.array().optional(),

  createdAt: z.number(),
  updatedAt: z.number()
})

export type Attachment = z.infer<typeof Attachment>

/**
 * The columns an `attachments` row snapshots from the `medias` row it points
 * at: the BlurHash placeholder, the focal point, and the stored thumbnail's
 * public URL.
 *
 * The snapshot is what every reader actually serves — `getMastodonAttachment`
 * below and the timeline's `Media` component both read the attachment row, not
 * the media row — so any path that writes an attachment has to fill these in
 * or the post renders without a placeholder and serialises `blurhash: null`.
 *
 * Every field is required rather than optional so a new write path cannot
 * quietly omit one. `@/lib/services/medias/attachmentMediaMetadata` resolves
 * them.
 */
export interface AttachmentMediaMetadata {
  blurhash: string | null
  focus: { x: number; y: number } | null
  thumbnailUrl: string | null
}

const getPathnameFromUrl = (value: string) => {
  try {
    return new URL(value, 'https://local.invalid').pathname.toLowerCase()
  } catch {
    return value.toLowerCase().split('?')[0].split('#')[0]
  }
}

const hasFitnessExtension = (value: string) => {
  const lowerValue = value.toLowerCase()
  const pathname = getPathnameFromUrl(value)

  return FITNESS_FILE_EXTENSIONS.some(
    (ext) => lowerValue.endsWith(ext) || pathname.endsWith(ext)
  )
}

/**
 * The two media kinds that carry their own geometry and can therefore be laid
 * out in a picture box: an image or a video. Audio has controls rather than a
 * frame, and a fitness file or a PDF has nothing to render at all, so both are
 * kept out of the picture layouts and handled separately by their surface.
 */
export const isVisualAttachment = (
  attachment: Pick<Attachment, 'mediaType'> & {
    url?: string
    thumbnailUrl?: string | null
  }
) =>
  attachment.mediaType.startsWith('image') ||
  attachment.mediaType.startsWith('video') ||
  Boolean(attachment.thumbnailUrl) ||
  Boolean(attachment.url && /\.(mp4|webm|m3u8)(?:[?#]|$)/i.test(attachment.url))

/** Media that plays but has no frame — an `<audio controls>` element. */
export const isAudibleAttachment = (
  attachment: Pick<Attachment, 'mediaType'>
) => attachment.mediaType.startsWith('audio')

/**
 * Whether `lib/components/posts/media.tsx` will produce an element for this
 * attachment at all. It renders image, video and audio and returns `null` for
 * everything else, so a fitness `.fit` file or a PDF placed in a media layout
 * is an empty box. Keep this in step with `Media`'s branches: a surface asking
 * whether it has any media to show must ask this, not `attachments.length`.
 */
export const isRenderableAttachment = (
  attachment: Pick<Attachment, 'mediaType'>
) => isVisualAttachment(attachment) || isAudibleAttachment(attachment)

export const isFitnessAttachment = (
  attachment: Pick<Attachment, 'mediaType' | 'url' | 'name'>
) => {
  const mediaType = attachment.mediaType.toLowerCase()
  const pathname = getPathnameFromUrl(attachment.url)

  if (
    FITNESS_MEDIA_TYPES.includes(mediaType) ||
    FITNESS_MEDIA_TYPE_PATTERN.test(mediaType)
  ) {
    return true
  }

  if (pathname.includes(FITNESS_FILE_PATH_SEGMENT)) {
    return true
  }

  return (
    hasFitnessExtension(attachment.url) || hasFitnessExtension(attachment.name)
  )
}

export const getDocumentFromAttachment = (attachment: Attachment) =>
  Document.parse({
    type: 'Document',
    mediaType: attachment.mediaType,
    url: attachment.url,
    ...(attachment.width ? { width: attachment.width } : null),
    ...(attachment.height ? { height: attachment.height } : null),
    name: attachment.name,
    ...(attachment.blurhash ? { blurhash: attachment.blurhash } : null),
    ...(attachment.focus
      ? { focalPoint: [attachment.focus.x, attachment.focus.y] }
      : null)
  })

const hasKnownDimensions = (
  attachment: Pick<Attachment, 'width' | 'height'>
): attachment is { width: number; height: number } =>
  typeof attachment.width === 'number' &&
  attachment.width > 0 &&
  typeof attachment.height === 'number' &&
  attachment.height > 0

export const getMastodonAttachment = (attachment: Attachment) => {
  const knownDimensions = hasKnownDimensions(attachment)
    ? {
        width: attachment.width,
        height: attachment.height,
        size: `${attachment.width}x${attachment.height}`,
        aspect: attachment.width / attachment.height
      }
    : null

  if (
    attachment.mediaType.startsWith('image') &&
    (attachment.mediaType !== 'image/gif' || Boolean(attachment.mediaId))
  ) {
    // Without a known size there is no meta at all (the schema needs
    // `original`), as Mastodon does; a focus point alone is dropped.
    const meta = knownDimensions && {
      original: knownDimensions,
      ...(attachment.focus ? { focus: attachment.focus } : {})
    }
    return Mastodon.MediaTypes.Image.parse({
      id: attachment.id,
      url: attachment.url,
      preview_url: attachment.thumbnailUrl || attachment.url,
      remote_url: null,
      description: attachment.name,
      type: 'image',
      ...(meta ? { meta } : {}),
      blurhash: attachment.blurhash ?? null
    })
  }
  if (attachment.playbackType === 'gifv') {
    const meta = knownDimensions && {
      ...knownDimensions,
      original: knownDimensions,
      ...(attachment.thumbnailUrl ? { small: knownDimensions } : {}),
      ...(attachment.focus ? { focus: attachment.focus } : {})
    }
    return Mastodon.MediaTypes.Gifv.parse({
      id: attachment.id,
      url: attachment.url,
      preview_url: attachment.thumbnailUrl ?? null,
      remote_url: null,
      description: attachment.name,
      type: 'gifv',
      ...(meta ? { meta } : {}),
      blurhash: attachment.blurhash ?? null
    })
  }
  if (
    attachment.mediaType.startsWith('video') ||
    attachment.mediaType === BLUESKY_VIDEO_MEDIA_TYPE
  ) {
    const meta = knownDimensions && {
      ...knownDimensions,
      original: knownDimensions,
      ...(attachment.focus ? { focus: attachment.focus } : {})
    }
    return Mastodon.MediaTypes.Video.parse({
      id: attachment.id,
      url: attachment.url,
      preview_url: attachment.thumbnailUrl ?? null,
      remote_url: null,
      description: attachment.name,
      type: 'video',
      ...(meta ? { meta } : {}),
      blurhash: attachment.blurhash ?? null
    })
  }
  // Everything else — an `audio/mp4` upload, a remote GIF — is Mastodon's
  // `unknown` type rather than a `null` entry, and the difference is the whole
  // post rather than one attachment. `media_attachments` is
  // `MediaAttachment.array()`, so a `null` failed `getMastodonStatus`'s closing
  // `Mastodon.Status.parse`: `getMastodonStatuses` dropped the status from the
  // page as un-hydratable and a single-status GET errored, which took a post
  // carrying one audio clip off the API entirely while the web UI still
  // rendered it. `unknown` carries the id, url, description and blurhash
  // without claiming dimensions or a duration this row does not store — and
  // carrying an id is also what lets an editing client name the attachment
  // instead of dropping it.
  return Mastodon.MediaTypes.Unknown.parse({
    id: attachment.id,
    url: attachment.url,
    preview_url: attachment.thumbnailUrl ?? null,
    remote_url: null,
    description: attachment.name,
    type: 'unknown',
    blurhash: attachment.blurhash ?? null
  })
}
