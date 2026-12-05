import { Attachment } from '@/lib/types/domain/attachment'
import {
  getDocumentFromAttachment,
  getMastodonAttachment,
  isAudibleAttachment,
  isFitnessAttachment,
  isRenderableAttachment,
  isVisualAttachment
} from '@/lib/types/domain/attachment'

describe('attachment', () => {
  const baseAttachment: Attachment = {
    id: 'attachment-123',
    actorId: 'https://example.com/users/test',
    statusId: 'https://example.com/statuses/456',
    type: 'Document',
    mediaType: 'image/jpeg',
    url: 'https://example.com/media/image.jpg',
    width: 1920,
    height: 1080,
    name: 'Test image',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }

  // `getMastodonAttachment` answers a union, and the `unknown` member carries no
  // `meta` — so reach for it through a narrowing check rather than an optional
  // chain the compiler cannot follow.
  const metaOf = (attachment: ReturnType<typeof getMastodonAttachment>) =>
    'meta' in attachment ? attachment.meta : undefined

  it('keeps the route map flag out of what clients and peers see', () => {
    const map = { ...baseAttachment, isRouteMap: true }
    expect(getDocumentFromAttachment(map)).not.toHaveProperty('isRouteMap')
    expect(getMastodonAttachment(map)).not.toHaveProperty('isRouteMap')
  })

  it('keeps status moderation fields out of what clients and peers see', () => {
    const moderated = {
      ...baseAttachment,
      statusSensitive: true,
      statusBlueskyLabels: [{ src: 'moderation' as const, val: 'nudity' }]
    }
    expect(getDocumentFromAttachment(moderated)).not.toHaveProperty(
      'statusSensitive'
    )
    expect(getDocumentFromAttachment(moderated)).not.toHaveProperty(
      'statusBlueskyLabels'
    )
    expect(getMastodonAttachment(moderated)).not.toHaveProperty(
      'statusSensitive'
    )
    expect(getMastodonAttachment(moderated)).not.toHaveProperty(
      'statusBlueskyLabels'
    )
  })

  describe('getDocumentFromAttachment', () => {
    it('converts attachment to Document schema', () => {
      const result = getDocumentFromAttachment(baseAttachment)

      expect(result).toEqual({
        type: 'Document',
        mediaType: 'image/jpeg',
        url: 'https://example.com/media/image.jpg',
        width: 1920,
        height: 1080,
        name: 'Test image'
      })
    })

    it('handles attachment without dimensions', () => {
      const attachmentNoDimensions = {
        ...baseAttachment,
        width: undefined,
        height: undefined
      }

      const result = getDocumentFromAttachment(attachmentNoDimensions)

      expect(result.type).toEqual('Document')
      expect(result.mediaType).toEqual('image/jpeg')
      expect(result.url).toEqual('https://example.com/media/image.jpg')
      expect(result.name).toEqual('Test image')
      expect(result.width).toBeUndefined()
      expect(result.height).toBeUndefined()
    })
  })

  describe('getMastodonAttachment', () => {
    it('returns image type for jpeg', () => {
      const result = getMastodonAttachment(baseAttachment)

      expect(result).not.toBeNull()
      expect(result?.type).toEqual('image')
      expect(result?.id).toEqual('attachment-123')
      expect(result?.url).toEqual('https://example.com/media/image.jpg')
      expect(result?.description).toEqual('Test image')
    })

    it.each(['image/png', 'image/webp'])(
      'returns image type for %s',
      (mediaType) => {
        const result = getMastodonAttachment({ ...baseAttachment, mediaType })

        expect(result?.type).toEqual('image')
      }
    )

    // `null` is not a MediaAttachment, and an entry with no id is one a client
    // cannot name — which an edit then reads as "remove it". Anything this
    // serializer cannot describe becomes Mastodon's `unknown` type instead,
    // carrying the id, url, description and blurhash it does have.
    it.each(['image/gif', 'image/webp', 'image/avif'])(
      'serializes local %s uploads as images, not video gifv',
      (mediaType) => {
        expect(
          getMastodonAttachment({
            ...baseAttachment,
            mediaType,
            mediaId: 'media-1'
          })
        ).toMatchObject({ type: 'image' })
      }
    )

    it.each([
      ['gif, which is excluded from the image type', 'image/gif'],
      ['an audio upload, which has no stored duration', 'audio/mp4'],
      ['an unrecognised type', 'application/octet-stream']
    ])('returns the unknown type for %s', (_description, mediaType) => {
      const result = getMastodonAttachment({
        ...baseAttachment,
        mediaType,
        blurhash: 'LEHV6nWB2yk8pyo0adR*'
      })

      expect(result).toMatchObject({
        type: 'unknown',
        id: 'attachment-123',
        url: 'https://example.com/media/image.jpg',
        description: 'Test image',
        blurhash: 'LEHV6nWB2yk8pyo0adR*'
      })
    })

    it.each([
      { mediaType: 'video/mp4', url: 'https://example.com/media/video.mp4' },
      { mediaType: 'video/webm', url: 'https://example.com/media/video.webm' }
    ])('returns video type for $mediaType', ({ mediaType, url }) => {
      const videoAttachment: Attachment = {
        ...baseAttachment,
        mediaType,
        url
      }

      const result = getMastodonAttachment(videoAttachment)

      expect(result).not.toBeNull()
      expect(result?.type).toEqual('video')
      expect(result?.id).toEqual('attachment-123')
      expect(result?.url).toEqual(url)
    })

    // The upload path stores a focal point for a video's preview frame the
    // same way it does for an image, so the video entity has to carry it or a
    // focus a client set on a video is stored and never returned.
    it('serializes the focal point on a video attachment', () => {
      const result = getMastodonAttachment({
        ...baseAttachment,
        mediaType: 'video/mp4',
        focus: { x: -0.25, y: 0.5 }
      })

      expect(result?.type).toEqual('video')
      expect(metaOf(result)).toMatchObject({ focus: { x: -0.25, y: 0.5 } })
    })

    it('serializes a Bluesky video as a video of its HLS playlist, with its poster', () => {
      const result = getMastodonAttachment({
        ...baseAttachment,
        mediaType: 'application/vnd.apple.mpegurl',
        url: 'https://video.bsky.app/watch/did/cid/playlist.m3u8',
        thumbnailUrl: 'https://video.bsky.app/watch/did/cid/thumbnail.jpg'
      })

      expect(result).toMatchObject({
        type: 'video',
        url: 'https://video.bsky.app/watch/did/cid/playlist.m3u8',
        preview_url: 'https://video.bsky.app/watch/did/cid/thumbnail.jpg'
      })
    })

    it('omits the focal point on a video attachment without one', () => {
      const result = getMastodonAttachment({
        ...baseAttachment,
        mediaType: 'video/mp4'
      })

      expect(metaOf(result)).not.toHaveProperty('focus')
    })

    it('returns gifv type for video attachment with playbackType gifv and preserves focus', () => {
      const gifvAttachment: Attachment = {
        ...baseAttachment,
        mediaType: 'video/mp4',
        playbackType: 'gifv',
        url: 'https://example.com/media/animation.mp4',
        focus: { x: 0.1, y: -0.3 }
      }

      const result = getMastodonAttachment(gifvAttachment)

      expect(result?.type).toEqual('gifv')
      expect(result?.url).toEqual('https://example.com/media/animation.mp4')
      expect(metaOf(result)).toMatchObject({
        focus: { x: 0.1, y: -0.3 }
      })
    })

    it.each([
      { description: 'image', mediaType: 'image/jpeg' },
      { description: 'video', mediaType: 'video/mp4' },
      {
        description: 'gifv',
        mediaType: 'video/mp4',
        playbackType: 'gifv' as const
      }
    ])(
      'omits size metadata when dimensions are unknown in $description',
      ({ mediaType, playbackType }) => {
        const attachmentNoDimensions: Attachment = {
          ...baseAttachment,
          mediaType,
          playbackType,
          width: undefined,
          height: undefined
        }

        const result = getMastodonAttachment(attachmentNoDimensions)
        const serialized = JSON.stringify(result)

        expect(result).not.toBeNull()
        expect(metaOf(result)).toBeUndefined()
        expect(serialized).not.toContain('undefined')
        expect(serialized).not.toContain('0x0')
      }
    )

    it('drops meta, focus included, when image dimensions are unknown', () => {
      const result = getMastodonAttachment({
        ...baseAttachment,
        width: undefined,
        height: undefined,
        focus: { x: 0.2, y: -0.4 }
      })

      expect(metaOf(result)).toBeUndefined()
      expect(JSON.stringify(result)).not.toContain('undefined')
    })

    it('falls back preview_url to url for images when thumbnailUrl is absent', () => {
      const withoutThumb = getMastodonAttachment({
        ...baseAttachment,
        thumbnailUrl: null
      })
      const withThumb = getMastodonAttachment({
        ...baseAttachment,
        thumbnailUrl: 'https://example.com/media/thumb.jpg'
      })

      expect(withoutThumb.preview_url).toBe(baseAttachment.url)
      expect(withThumb.preview_url).toBe('https://example.com/media/thumb.jpg')
    })

    it('calculates aspect ratio correctly', () => {
      const result = getMastodonAttachment(baseAttachment)

      // Asserted on the whole entity: `original` differs between the image and
      // video members, so only the image branch carries `size`/`aspect`.
      expect(result).toMatchObject({
        type: 'image',
        meta: {
          original: {
            size: '1920x1080',
            aspect: expect.closeTo(1920 / 1080)
          }
        }
      })
    })
  })

  describe('isFitnessAttachment', () => {
    it('returns true for fitness api references', () => {
      const result = isFitnessAttachment({
        mediaType: 'application/octet-stream',
        url: '/api/v1/fitness-files/fitness-file-id',
        name: 'workout.bin'
      })

      expect(result).toBe(true)
    })

    it('returns true for fit, gpx, and tcx mime types', () => {
      expect(
        isFitnessAttachment({
          mediaType: 'application/vnd.ant.fit',
          url: 'https://example.com/media/file.bin',
          name: 'file.bin'
        })
      ).toBe(true)

      expect(
        isFitnessAttachment({
          mediaType: 'application/gpx+xml',
          url: 'https://example.com/media/file.bin',
          name: 'file.bin'
        })
      ).toBe(true)

      expect(
        isFitnessAttachment({
          mediaType: 'application/tcx+xml',
          url: 'https://example.com/media/file.bin',
          name: 'file.bin'
        })
      ).toBe(true)
    })

    it('returns true when file name has fitness extension', () => {
      const result = isFitnessAttachment({
        mediaType: 'application/octet-stream',
        url: 'https://example.com/media/file.bin',
        name: 'Morning-Run.GPX'
      })

      expect(result).toBe(true)
    })

    it('returns false for non-fitness attachment', () => {
      const result = isFitnessAttachment({
        mediaType: 'image/png',
        url: 'https://example.com/media/image.png',
        name: 'image.png'
      })

      expect(result).toBe(false)
    })
  })

  describe('isVisualAttachment', () => {
    it.each([
      {
        description: 'returns true for image/jpeg',
        mediaType: 'image/jpeg',
        expected: true
      },
      {
        description: 'returns true for image/png',
        mediaType: 'image/png',
        expected: true
      },
      {
        description: 'returns true for image/gif',
        mediaType: 'image/gif',
        expected: true
      },
      {
        description: 'returns true for video/mp4',
        mediaType: 'video/mp4',
        expected: true
      },
      {
        description: 'returns true for video/quicktime',
        mediaType: 'video/quicktime',
        expected: true
      },
      {
        description: 'returns false for audio/mp4',
        mediaType: 'audio/mp4',
        expected: false
      },
      {
        description: 'returns false for audio/mpeg',
        mediaType: 'audio/mpeg',
        expected: false
      },
      {
        description: 'returns false for application/vnd.ant.fit',
        mediaType: 'application/vnd.ant.fit',
        expected: false
      },
      {
        description: 'returns false for application/gpx+xml',
        mediaType: 'application/gpx+xml',
        expected: false
      },
      {
        description: 'returns false for application/pdf',
        mediaType: 'application/pdf',
        expected: false
      },
      {
        description: 'returns false for an unknown media type',
        mediaType: '',
        expected: false
      },
      {
        description:
          'returns true for video stream URL with application/octet-stream',
        mediaType: 'application/octet-stream',
        url: 'https://example.com/stream.m3u8?token=xyz',
        expected: true
      },
      {
        description: 'returns true for attachment with thumbnailUrl',
        mediaType: 'application/octet-stream',
        thumbnailUrl: 'https://example.com/thumb.jpg',
        expected: true
      }
    ])('$description', ({ mediaType, url, thumbnailUrl, expected }) => {
      const result = isVisualAttachment({
        ...baseAttachment,
        mediaType,
        url: url ?? 'https://example.com/media/file.bin',
        thumbnailUrl: thumbnailUrl ?? null
      })

      expect(result).toBe(expected)
    })
  })

  describe('isRenderableAttachment', () => {
    // Must stay in step with the branches of lib/components/posts/media.tsx,
    // which renders image, video and audio and returns null for anything else.
    it.each([
      {
        description: 'returns true for image/jpeg',
        mediaType: 'image/jpeg',
        expected: true
      },
      {
        description: 'returns true for video/mp4',
        mediaType: 'video/mp4',
        expected: true
      },
      {
        description:
          'returns true for audio/mp4, which isVisualAttachment rejects',
        mediaType: 'audio/mp4',
        expected: true
      },
      {
        description: 'returns true for audio/mpeg',
        mediaType: 'audio/mpeg',
        expected: true
      },
      {
        description: 'returns false for a fitness file',
        mediaType: 'application/vnd.ant.fit',
        expected: false
      },
      {
        description: 'returns false for application/pdf',
        mediaType: 'application/pdf',
        expected: false
      },
      {
        description: 'returns false for an unknown media type',
        mediaType: '',
        expected: false
      }
    ])('$description', ({ mediaType, expected }) => {
      const result = isRenderableAttachment({ ...baseAttachment, mediaType })

      expect(result).toBe(expected)
    })
  })

  describe('isAudibleAttachment', () => {
    it.each([
      {
        description: 'returns true for audio/mp4',
        mediaType: 'audio/mp4',
        expected: true
      },
      {
        description: 'returns false for image/jpeg',
        mediaType: 'image/jpeg',
        expected: false
      },
      {
        description: 'returns false for video/mp4',
        mediaType: 'video/mp4',
        expected: false
      }
    ])('$description', ({ mediaType, expected }) => {
      const result = isAudibleAttachment({ ...baseAttachment, mediaType })

      expect(result).toBe(expected)
    })
  })
})
