import type { Attachment } from '@/lib/types/domain/attachment'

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

// The HLS playlist a Bluesky video's `video#view` carries, stored as the
// attachment's url with its thumbnail. The web UI shows the thumbnail with a
// play mark and plays the playlist in place when tapped (natively in Safari,
// through a lazily loaded hls.js elsewhere). Mastodon API clients get it as a
// video, since their players handle HLS.
export const BLUESKY_VIDEO_MEDIA_TYPE = 'application/vnd.apple.mpegurl'

// The one host the web UI plays Bluesky video from, and the CDN it redirects
// the playlist's parts to. The page's CSP lets `connect-src` reach both (hls.js
// fetches the playlist and segments), so a playlist anywhere else is never
// played here: its post links to Bluesky.
export const BLUESKY_VIDEO_ORIGIN = 'https://video.bsky.app'
export const BLUESKY_VIDEO_CDN_ORIGIN = 'https://video.cdn.bsky.app'

export const isBlueskyVideoPlaylistUrl = (url: string): boolean => {
  try {
    return new URL(url).origin === BLUESKY_VIDEO_ORIGIN
  } catch {
    return false
  }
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
