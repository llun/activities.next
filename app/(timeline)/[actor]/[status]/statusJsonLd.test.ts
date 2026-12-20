import type { Attachment } from '@/lib/types/domain/attachment'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { buildStatusJsonLd } from './statusJsonLd'

const BASE_URL = 'https://llun.social'
const HOST = 'llun.social'
const AUTHOR_ID = 'https://llun.social/users/anna'
const STATUS_URL = 'https://llun.social/@anna@llun.social/status-1'
const AUTHOR_URL = 'https://llun.social/@anna@llun.social'

const makeNote = (overrides: Partial<StatusNote> = {}): StatusNote => ({
  id: `${AUTHOR_ID}/statuses/status-1`,
  type: 'Note',
  actorId: AUTHOR_ID,
  actor: {
    id: AUTHOR_ID,
    username: 'anna',
    domain: HOST,
    name: 'Anna',
    followersUrl: `${AUTHOR_ID}/followers`,
    inboxUrl: `${AUTHOR_ID}/inbox`,
    sharedInboxUrl: `${BASE_URL}/inbox`,
    followingCount: 0,
    followersCount: 0,
    statusCount: 1,
    lastStatusAt: 1,
    createdAt: 1
  },
  url: STATUS_URL,
  text: 'Morning coffee',
  reply: '',
  replies: [],
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: [],
  edits: [],
  isLocalActor: true,
  isActorLiked: false,
  isActorBookmarked: false,
  actorAnnounceStatusId: null,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  createdAt: Date.UTC(2026, 11, 19, 10, 0, 0),
  updatedAt: Date.UTC(2026, 11, 19, 10, 0, 0),
  ...overrides
})

const makeAttachment = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: 'att-1',
  actorId: AUTHOR_ID,
  statusId: `${AUTHOR_ID}/statuses/status-1`,
  type: 'Document',
  mediaType: 'image/jpeg',
  url: `${BASE_URL}/api/v1/files/medias/photo-1.jpg`,
  name: '',
  createdAt: Date.UTC(2026, 11, 19, 10, 0, 0),
  updatedAt: Date.UTC(2026, 11, 19, 10, 0, 0),
  ...overrides
})

const build = (
  actualStatus: StatusNote | StatusPoll,
  isFitnessCompleted = false
) =>
  buildStatusJsonLd({
    actualStatus,
    statusUrl: STATUS_URL,
    authorUrl: AUTHOR_URL,
    authorFallbackName: '@anna@llun.social',
    baseUrl: BASE_URL,
    host: HOST,
    isFitnessCompleted
  })

describe('buildStatusJsonLd', () => {
  it.each([
    {
      description: 'local Markdown note',
      note: makeNote({
        isLocalActor: true,
        text: 'Check **bold** and [docs](https://example.com) #cycling'
      }),
      expectedText: 'Check bold and docs #cycling'
    },
    {
      description: 'remote HTML note with custom emoji',
      note: makeNote({
        isLocalActor: false,
        text: '<p>Great ride :bike: <img alt=":untrusted:" src="https://remote.test/x.png" /> &amp; sun</p>',
        tags: [
          {
            id: 'emoji-bike',
            statusId: 'status-1',
            type: 'emoji',
            name: ':bike:',
            value: 'https://remote.test/bike.png',
            createdAt: 1,
            updatedAt: 1
          }
        ]
      }),
      expectedText: 'Great ride :bike: & sun'
    },
    {
      description: 'local custom emoji-only note',
      note: makeNote({
        isLocalActor: true,
        text: ':blobcat:',
        tags: [
          {
            id: 'emoji-1',
            statusId: 'status-1',
            type: 'emoji',
            name: ':blobcat:',
            value: 'https://llun.social/emoji/blobcat.png',
            createdAt: 1,
            updatedAt: 1
          }
        ]
      }),
      expectedText: ':blobcat:'
    }
  ])('extracts plain text for $description', ({ note, expectedText }) => {
    const jsonLd = build(note)
    expect(jsonLd?.text).toBe(expectedText)
  })

  it('collects unique http(s) images, resolves root-relative paths, and skips fitness files or unsafe URLs', () => {
    const jsonLd = build(
      makeNote({
        text: '',
        attachments: [
          makeAttachment({ id: 'img-1', url: '/api/v1/files/medias/a.jpg' }),
          makeAttachment({
            id: 'img-dup',
            url: 'https://llun.social/api/v1/files/medias/a.jpg'
          }),
          makeAttachment({
            id: 'img-2',
            url: 'https://cdn.llun.social/medias/b.webp',
            mediaType: 'image/webp'
          }),
          makeAttachment({
            id: 'fit-file',
            url: 'https://llun.social/api/v1/fitness-files/fit-1',
            mediaType: 'image/jpeg',
            name: 'ride.fit'
          }),
          makeAttachment({
            id: 'proto-rel',
            url: '//evil.example/steal.jpg'
          }),
          makeAttachment({
            id: 'bad-scheme',
            url: 'javascript:alert(1)'
          })
        ]
      })
    )

    expect(jsonLd?.text).toBeUndefined()
    expect(jsonLd?.image).toEqual([
      'https://llun.social/api/v1/files/medias/a.jpg',
      'https://cdn.llun.social/medias/b.webp'
    ])
  })

  it('builds VideoObject entries for video and gifv attachments that have thumbnails', () => {
    const jsonLd = build(
      makeNote({
        text: '',
        attachments: [
          makeAttachment({
            id: 'vid-1',
            mediaType: 'video/mp4',
            url: '/api/v1/files/medias/one.mp4',
            thumbnailUrl: '/api/v1/files/medias/one.jpg',
            name: '',
            createdAt: Date.UTC(2026, 11, 19, 9, 30, 0)
          }),
          makeAttachment({
            id: 'gifv-1',
            mediaType: 'video/mp4',
            playbackType: 'gifv',
            url: 'https://cdn.llun.social/two.mp4',
            thumbnailUrl: 'https://cdn.llun.social/two.jpg',
            name: 'Looping clip',
            createdAt: Number.NaN
          }),
          makeAttachment({
            id: 'gif-marked-gifv',
            mediaType: 'image/gif',
            playbackType: 'gifv',
            url: 'https://cdn.llun.social/loop.gif',
            thumbnailUrl: 'https://cdn.llun.social/loop.jpg',
            name: 'Animated GIF'
          }),
          makeAttachment({
            id: 'vid-no-thumb',
            mediaType: 'video/mp4',
            url: 'https://cdn.llun.social/three.mp4',
            thumbnailUrl: null
          })
        ]
      })
    )

    expect(jsonLd?.image).toBe('https://cdn.llun.social/loop.gif')
    expect(jsonLd?.video).toEqual([
      {
        '@type': 'VideoObject',
        name: "Anna's video",
        contentUrl: 'https://llun.social/api/v1/files/medias/one.mp4',
        thumbnailUrl: 'https://llun.social/api/v1/files/medias/one.jpg',
        uploadDate: '2026-12-19T09:30:00.000Z'
      },
      {
        '@type': 'VideoObject',
        name: 'Looping clip',
        contentUrl: 'https://cdn.llun.social/two.mp4',
        thumbnailUrl: 'https://cdn.llun.social/two.jpg',
        uploadDate: '2026-12-19T10:00:00.000Z'
      }
    ])
  })

  it.each([
    {
      description: 'empty note without media',
      note: makeNote({ text: '<p>   </p>' })
    },
    {
      description: 'video-only note without thumbnailUrl',
      note: makeNote({
        text: '',
        attachments: [
          makeAttachment({
            mediaType: 'video/mp4',
            url: 'https://llun.social/api/v1/files/medias/raw.mp4',
            thumbnailUrl: null
          })
        ]
      })
    },
    {
      description: 'audio-only note without caption',
      note: makeNote({
        text: '',
        attachments: [
          makeAttachment({
            mediaType: 'audio/mpeg',
            url: 'https://llun.social/api/v1/files/medias/clip.mp3'
          })
        ]
      })
    },
    {
      description: 'remote note with root-relative media path',
      note: makeNote({
        isLocalActor: false,
        text: '',
        attachments: [
          makeAttachment({ url: '/api/v1/files/medias/foreign.jpg' })
        ]
      })
    },
    {
      description: 'invalid createdAt timestamp',
      note: makeNote({ createdAt: Number.NaN })
    }
  ])('returns null for $description', ({ note }) => {
    expect(build(note)).toBeNull()
  })

  it('keeps text on sensitive post with caption while omitting sensitive media', () => {
    const jsonLd = build(
      makeNote({
        text: 'Caption stays visible',
        sensitive: true,
        attachments: [makeAttachment()]
      })
    )

    expect(jsonLd?.text).toBe('Caption stays visible')
    expect(jsonLd?.image).toBeUndefined()
  })

  it('suppresses fitness ExerciseAction and hidden body behind a content warning', () => {
    const jsonLd = build(
      makeNote({
        summary: 'Injury report',
        text: 'Detailed ride notes',
        fitness: {
          id: 'fit-1',
          fileName: 'ride.fit',
          fileType: 'fit',
          mimeType: 'application/octet-stream',
          bytes: 1000,
          url: 'https://llun.social/api/v1/fitness-files/fit-1',
          processingStatus: 'completed',
          activityType: 'ride',
          totalDistanceMeters: 42_000,
          hasMapData: true
        },
        attachments: [makeAttachment({ isRouteMap: true })]
      }),
      true
    )

    expect(jsonLd?.text).toBe('Injury report')
    expect(jsonLd?.about).toBeUndefined()
    expect(jsonLd?.image).toBeUndefined()
  })

  it('tolerates attachments with omitted name, mediaType, or url fields', () => {
    const jsonLd = build(
      makeNote({
        text: '',
        attachments: [
          {
            ...makeAttachment({
              url: 'https://llun.social/api/v1/files/medias/unnamed.jpg'
            }),
            name: undefined as unknown as string
          },
          {
            ...makeAttachment(),
            mediaType: undefined as unknown as string
          },
          {
            ...makeAttachment(),
            url: undefined as unknown as string
          }
        ]
      })
    )

    expect(jsonLd?.image).toBe(
      'https://llun.social/api/v1/files/medias/unnamed.jpg'
    )
  })

  it('suppresses hidden body, media, and ExerciseAction even when a content warning strips to empty plain text or holds an emoji img', () => {
    expect(
      build(
        makeNote({
          summary: '<b></b>',
          text: 'Hidden spoiler body',
          attachments: [makeAttachment()]
        })
      )
    ).toBeNull()

    const emojiWarned = build(
      makeNote({
        summary: '<img alt=":spoiler:" src="https://remote.test/s.png" />',
        text: 'Hidden spoiler body',
        attachments: [makeAttachment()]
      })
    )
    expect(emojiWarned?.text).toBe(':spoiler:')
    expect(emojiWarned?.image).toBeUndefined()
  })

  it('keeps author caption on completed fitness posts while still emitting ExerciseAction', () => {
    const jsonLd = build(
      makeNote({
        text: 'Fast group ride',
        fitness: {
          id: 'fit-1',
          fileName: 'ride.fit',
          fileType: 'fit',
          mimeType: 'application/octet-stream',
          bytes: 1000,
          url: 'https://llun.social/api/v1/fitness-files/fit-1',
          processingStatus: 'completed',
          activityType: 'ride',
          totalDistanceMeters: 25_400,
          hasMapData: false
        }
      }),
      true
    )

    expect(jsonLd?.text).toBe('Fast group ride')
    expect(jsonLd?.about).toEqual({
      '@type': 'ExerciseAction',
      exerciseType: 'ride',
      distance: { '@type': 'Distance', name: '25.40 km' }
    })
  })

  it('accepts epoch 0 as a valid datePublished timestamp', () => {
    const jsonLd = build(makeNote({ createdAt: 0 }))
    expect(jsonLd?.datePublished).toBe('1970-01-01T00:00:00.000Z')
  })
})
