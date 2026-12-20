import sharp from 'sharp'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { CROSSPOST_BLUESKY_JOB_NAME } from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  BlueskyHostedAccountInactiveError,
  BlueskyRequestError,
  BlueskySessionEndedError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import {
  getPublicPosts,
  getPublicProfiles
} from '@/lib/services/bluesky/appview'
import {
  BLUESKY_CROSSPOST_ACCOUNT_CHANGED_MESSAGE,
  BLUESKY_CROSSPOST_COLLISION_MESSAGE,
  BLUESKY_CROSSPOST_FAILED_MESSAGE,
  BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE,
  BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE,
  BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE,
  BLUESKY_CROSSPOST_QUEUE_FAILED_MESSAGE,
  BLUESKY_CROSSPOST_QUOTED_NOT_READY_MESSAGE,
  BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE,
  BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE,
  crosspostStatus,
  enqueueBlueskyCrosspost
} from '@/lib/services/bluesky/crosspost'
import {
  BLUESKY_NOT_ALLOWED_MESSAGE,
  isBlueskyAllowed
} from '@/lib/services/bluesky/policy'
import { renderStatsCard } from '@/lib/services/bluesky/statsCardImage'
import { deterministicTid } from '@/lib/services/bluesky/tid'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import { getQueue } from '@/lib/services/queue'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { safeImageFetch } from '@/lib/utils/safeImageDownload'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyAgent: vi.fn()
}))

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPosts: vi.fn(),
  getPublicProfiles: vi.fn()
}))

vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))

const queue = { publish: vi.fn(), runsInline: false }
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn(() => queue) }))
// A merged profile's hosted account counts as public here; the hidden case is
// in fediverseMentions.test.ts.
vi.mock('@/lib/services/bluesky/hostedPublic', () => ({
  isHostedBlueskyActorPublic: vi.fn(async () => true)
}))

// The real card, wrapped so a test can make drawing it fail.
vi.mock('@/lib/services/bluesky/statsCardImage', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('@/lib/services/bluesky/statsCardImage')
    >()
  return { ...original, renderStatsCard: vi.fn(original.renderStatsCard) }
})

vi.mock('@/lib/services/medias/readStoredMedia', () => ({
  readStoredImage: vi.fn()
}))

// A stored media URL is /api/v1/files/<path>; anything else is not ours.
vi.mock('@/lib/services/medias/mediaFileUrl', () => ({
  getMediaPathFromFileUrl: (url: string) =>
    url.startsWith('https://media.test/files/')
      ? url.slice('https://media.test/files/'.length)
      : null
}))

vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  getServedHostConfig: () => ({})
}))

vi.mock('@/lib/utils/safeImageDownload', () => ({
  safeImageFetch: vi.fn()
}))

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: vi.fn()
}))

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const OTHER_DID = `did:plc:${'b'.repeat(24)}`
const cid = (letter: string) => `bafyrei${letter.repeat(52)}`
const postUri = (rkey: string, did = OWN_DID) =>
  `at://${did}/app.bsky.feed.post/${rkey}`

let counter = 0
const nextId = (name: string) => `${name}-${++counter}`

describe('Bluesky cross-post', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  let unlinked: Actor
  const get = vi.fn()
  const post = vi.fn()
  const uploadBlob = vi.fn()
  let png: Buffer

  const createAccount = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `privateKey-${username}`,
      publicKey: `publicKey-${username}`
    })
    return (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/${username}`
    })) as Actor
  }

  const createNote = async ({
    text = 'Hello Bluesky',
    to = [ACTIVITY_STREAM_PUBLIC],
    by = actor,
    ...rest
  }: {
    text?: string
    to?: string[]
    by?: Actor
    summary?: string
    reply?: string
    sensitive?: boolean
    language?: string
  } = {}) => {
    const id = `${by.id}/statuses/${nextId('note')}`
    await database.createNote({
      id,
      url: `https://${TEST_DOMAIN}/@${by.username}/${counter}`,
      actorId: by.id,
      to,
      cc: [],
      text,
      ...rest
    })
    return (await database.getStatus({
      statusId: id,
      withReplies: false
    })) as StatusNote
  }

  const claim = async <T extends Status>(status: T, did?: string) => {
    await database.claimBlueskyCrosspost({
      statusId: status.id,
      actorId: status.actorId,
      ...(did !== undefined ? { did } : null)
    })
    return status
  }

  // A stored image the status's own actor owns, and the attachment pointing at
  // it. The attachment URL is deliberately not the media's own path: the
  // cross-post must read the media row, never the client-supplied URL.
  const createImageAttachment = async ({
    status,
    index,
    by = actor,
    uploadState = 'verified',
    isRouteMap = false,
    mediaType = 'image/png',
    name = `alt ${index}`
  }: {
    status: StatusNote
    index: number
    by?: Actor
    uploadState?: 'pending' | 'verified'
    isRouteMap?: boolean
    mediaType?: string
    name?: string
  }) => {
    const media = await database.createMedia({
      actorId: by.id,
      original: {
        path: `medias/photo-${index}.png`,
        bytes: png.length,
        mimeType: 'image/png',
        metaData: {
          width: 4,
          height: 2,
          upload: { state: uploadState }
        }
      }
    })
    await database.createAttachment({
      actorId: status.actorId,
      statusId: status.id,
      mediaType,
      url: `https://media.test/files/elsewhere-${index}.png`,
      width: 4,
      height: 2,
      name,
      mediaId: media!.id,
      isRouteMap,
      createdAt: Date.now() + index
    })
    return media!
  }

  const createCall = (call = 0) =>
    post.mock.calls.filter(
      ([nsid]) => nsid === 'com.atproto.repo.createRecord'
    )[call]?.[1]

  const createdRecord = (call = 0) => createCall(call)?.record

  const answerCreate = (_label?: string) =>
    post.mockImplementationOnce(async (_nsid, body) => ({
      uri: postUri(body.rkey as string),
      cid: cid('c')
    }))

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    actor = await createAccount('crossposter')
    unlinked = await createAccount('notlinked')
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did: OWN_DID,
      handle: 'me.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    png = await sharp({
      create: { width: 4, height: 2, channels: 3, background: '#f00' }
    })
      .png()
      .toBuffer()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(isBlueskyAllowed).mockReset().mockResolvedValue(true)
    vi.mocked(getPublicPosts).mockReset().mockResolvedValue([])
    vi.mocked(getPublicProfiles).mockReset().mockResolvedValue([])
    vi.mocked(readStoredImage).mockReset()
    vi.mocked(safeImageFetch).mockReset()
    vi.mocked(safeRemoteFetch)
      .mockReset()
      .mockRejectedValue(new Error('No link preview in test'))
    vi.mocked(getQueue).mockClear()
    queue.publish.mockReset().mockResolvedValue(undefined)
    queue.runsInline = false
    get.mockReset()
    post.mockReset()
    uploadBlob.mockReset()
    uploadBlob.mockImplementation(async (_bytes, mimeType: string) => ({
      $type: 'blob',
      ref: { $link: `blob-${uploadBlob.mock.calls.length}` },
      mimeType,
      size: 10
    }))
    vi.mocked(getBlueskyAgent)
      .mockReset()
      .mockResolvedValue({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post,
        uploadBlob
      } as BlueskyAgent)
  })

  describe('crosspostStatus', () => {
    it('posts the plain text with facets and records the uri', async () => {
      const status = await claim(
        await createNote({
          text: 'Hello **world** [site](https://example.com/a) #tag',
          language: 'en'
        })
      )
      answerCreate('3kplain')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record).toMatchObject({
        $type: 'app.bsky.feed.post',
        text: 'Hello world site https://example.com/a #tag',
        langs: ['en'],
        createdAt: new Date(status.createdAt).toISOString()
      })
      expect(record.facets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: 'https://example.com/a'
              }
            ]
          }),
          expect.objectContaining({
            features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'tag' }]
          })
        ])
      )
      expect(record).not.toHaveProperty('embed')
      // A post that quotes nothing asks Bluesky nothing.
      expect(get).not.toHaveBeenCalled()
      expect(post).toHaveBeenCalledWith('com.atproto.repo.createRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: deterministicTid(status.createdAt, status.id),
        record
      })
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id)),
        cid: cid('c'),
        error: null
      })
    })

    it('turns quoting off on the copy of a post nobody may quote', async () => {
      const note = await createNote({ text: 'No quotes' })
      await database.updateStatusQuoteApprovalPolicy({
        statusId: note.id,
        quoteApprovalPolicy: 'nobody'
      })
      const status = await claim(note)
      answerCreate('3kgated')
      // No gate yet; then its createRecord.
      get.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.getRecord',
          400,
          'RecordNotFound'
        )
      )
      post.mockResolvedValueOnce({})

      await crosspostStatus(database, status.id)

      const rkey = deterministicTid(status.createdAt, status.id)
      expect(createCall(1)).toEqual({
        repo: OWN_DID,
        collection: 'app.bsky.feed.postgate',
        rkey,
        record: {
          $type: 'app.bsky.feed.postgate',
          createdAt: expect.any(String),
          post: postUri(rkey),
          embeddingRules: [{ $type: 'app.bsky.feed.postgate#disableRule' }]
        }
      })
    })

    it('writes no quote settings for a post anyone may quote', async () => {
      const status = await claim(await createNote({ text: 'Quote me' }))
      answerCreate('3kopen')
      await crosspostStatus(database, status.id)
      expect(createCall(1)).toBeUndefined()
      expect(get).not.toHaveBeenCalledWith(
        'com.atproto.repo.getRecord',
        expect.objectContaining({ collection: 'app.bsky.feed.postgate' })
      )
    })

    it('normalizes underscore language tags to BCP-47 hyphens and omits invalid language values', async () => {
      const zhTw = await claim(
        await createNote({ text: 'Traditional Chinese', language: 'zh_TW' })
      )
      answerCreate('3kzhtw')
      await crosspostStatus(database, zhTw.id)
      expect(createdRecord(0).langs).toEqual(['zh-TW'])

      const invalid = await claim(
        await createNote({ text: 'Bad lang', language: 'not_a_valid_tag!' })
      )
      answerCreate('3kbadlang')
      await crosspostStatus(database, invalid.id)
      expect(createdRecord(1)).not.toHaveProperty('langs')

      const longPrimary = await claim(
        await createNote({ text: 'Long primary', language: 'english' })
      )
      answerCreate('3klonglang')
      await crosspostStatus(database, longPrimary.id)
      expect(createdRecord(2)).not.toHaveProperty('langs')
    })

    it('cuts a long post at a sentence end with a link to the full post', async () => {
      const sentence = 'This is one complete sentence of the long post. '
      const status = await claim(
        await createNote({ text: sentence.repeat(10).trim() })
      )
      answerCreate('3klong')

      await crosspostStatus(database, status.id)

      const { text } = createdRecord()
      expect(text.endsWith(`post.… ${status.url}`)).toBe(true)
      expect([...new Intl.Segmenter().segment(text)].length).toBeLessThan(301)
      expect(createdRecord().facets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            features: [
              { $type: 'app.bsky.richtext.facet#link', uri: status.url }
            ]
          })
        ])
      )
    })

    it('uploads up to four images as an images embed with alt text', async () => {
      const status = await createNote({ text: 'Photos', sensitive: true })
      for (let index = 0; index < 4; index++) {
        await createImageAttachment({ status, index })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kimages')

      await crosspostStatus(database, status.id)

      expect(uploadBlob).toHaveBeenCalledTimes(4)
      // The media row's own stored path is read, not the attachment URL.
      expect(readStoredImage).toHaveBeenCalledWith(
        database,
        'medias/photo-0.png'
      )
      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.images')
      expect(record.embed.images).toHaveLength(4)
      expect(record.embed.images[0]).toEqual({
        image: expect.objectContaining({ $type: 'blob' }),
        alt: 'alt 0',
        aspectRatio: { width: 4, height: 2 }
      })
      expect(record.text).toBe('Photos')
      // Sensitive images without a content warning carry the label.
      expect(record.labels).toEqual({
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      })
    })

    it('sends five to ten images as a gallery, and links to the post past ten', async () => {
      const status = await createNote({ text: 'Big set' })
      for (let index = 0; index < 11; index++) {
        await createImageAttachment({ status, index })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kgallery')

      await crosspostStatus(database, status.id)

      expect(uploadBlob).toHaveBeenCalledTimes(10)
      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.gallery')
      expect(record.embed.items).toHaveLength(10)
      expect(record.embed.items[9]).toEqual({
        $type: 'app.bsky.embed.gallery#image',
        image: expect.objectContaining({ $type: 'blob' }),
        alt: 'alt 9',
        aspectRatio: { width: 4, height: 2 }
      })
      expect(record.text).toBe(`Big set\n\n${status.url}`)
    })

    it('sends a gallery of six with no link back', async () => {
      const status = await createNote({ text: 'Six' })
      for (let index = 0; index < 6; index++) {
        await createImageAttachment({ status, index })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3ksix')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.gallery')
      expect(record.embed.items).toHaveLength(6)
      expect(record.text).toBe('Six')
    })

    it('falls back to four images and a link when the PDS refuses the gallery', async () => {
      const status = await createNote({ text: 'Old PDS' })
      for (let index = 0; index < 6; index++) {
        await createImageAttachment({ status, index })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRecord'
        )
      )
      answerCreate('3kfallback')

      await crosspostStatus(database, status.id)

      // Uploaded once; the fallback reuses the first four blobs.
      expect(uploadBlob).toHaveBeenCalledTimes(6)
      expect(createdRecord(0).embed.$type).toBe('app.bsky.embed.gallery')
      const fallback = createdRecord(1)
      expect(fallback.embed.$type).toBe('app.bsky.embed.images')
      expect(fallback.embed.images).toHaveLength(4)
      expect(fallback.text).toBe(`Old PDS\n\n${status.url}`)
      expect(
        await database.getBlueskyCrosspost({ statusId: status.id })
      ).toEqual(expect.objectContaining({ state: 'posted' }))
    })

    it('falls back to the post’s first four images only, never filling in from later ones', async () => {
      const status = await createNote({ text: 'Old PDS, one skipped' })
      for (let index = 0; index < 6; index++) {
        // The second image is not the status actor's, so it is skipped.
        await createImageAttachment({
          status,
          index,
          ...(index === 1 ? { by: unlinked } : {})
        })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRecord'
        )
      )
      answerCreate('3kfallbackskip')

      await crosspostStatus(database, status.id)

      const gallery = createdRecord(0).embed.items
      expect(gallery).toHaveLength(5)
      // Images 1, 3 and 4 of the post: the fifth is not moved up into the
      // fourth place, so an edit can pair alt texts by position.
      const fallback = createdRecord(1).embed.images
      expect(fallback.map((image: { alt: string }) => image.alt)).toEqual(
        gallery.slice(0, 3).map((item: { alt: string }) => item.alt)
      )
    })

    it('sends only the post’s first four images when one cannot go and four or fewer are left', async () => {
      const status = await createNote({ text: 'Five, one skipped' })
      for (let index = 0; index < 5; index++) {
        // The second image is not the status actor's, so it is skipped.
        await createImageAttachment({
          status,
          index,
          ...(index === 1 ? { by: unlinked } : {})
        })
      }
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kfourskip')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.images')
      // Images 1, 3 and 4 of the post, never the fifth in the fourth place,
      // so an edit can pair alt texts by position.
      expect(
        record.embed.images.map((image: { alt: string }) => image.alt)
      ).toEqual(['alt 0', 'alt 2', 'alt 3'])
      expect(record.text).toBe(`Five, one skipped\n\n${status.url}`)
    })

    it('skips an image the status actor does not own, a pending upload and a route map', async () => {
      const status = await createNote({ text: 'Mixed' })
      // Owned by another actor: the media row is not the status actor's.
      await createImageAttachment({ status, index: 0, by: unlinked })
      // A presigned upload whose bytes are still the client's.
      await createImageAttachment({ status, index: 1, uploadState: 'pending' })
      // A fitness route map is never a Bluesky photo.
      await createImageAttachment({ status, index: 2, isRouteMap: true })
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kskip')

      await crosspostStatus(database, status.id)

      expect(uploadBlob).not.toHaveBeenCalled()
      expect(readStoredImage).not.toHaveBeenCalled()
      const record = createdRecord()
      expect(record).not.toHaveProperty('embed')
      // Dropped media forces the link back to the post.
      expect(record.text).toBe(`Mixed\n\n${status.url}`)
    })

    it('says only the content warning and the link, without images or label', async () => {
      const status = await createNote({
        text: 'Hidden text',
        summary: 'Spoilers ahead',
        sensitive: true
      })
      await database.createAttachment({
        actorId: actor.id,
        statusId: status.id,
        mediaType: 'image/png',
        url: 'https://media.test/files/cw.png',
        width: 4,
        height: 2
      })
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kcw')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.text).toBe(`Spoilers ahead\n\n${status.url}`)
      expect(record).not.toHaveProperty('embed')
      expect(record).not.toHaveProperty('labels')
      expect(uploadBlob).not.toHaveBeenCalled()
    })

    it('links a poll to where it is voted on', async () => {
      const id = `${actor.id}/statuses/${nextId('poll')}`
      await database.createPoll({
        id,
        url: `https://${TEST_DOMAIN}/@crossposter/poll`,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Which one?',
        choices: ['A', 'B'],
        endAt: Date.now() + 60_000
      })
      await database.claimBlueskyCrosspost({ statusId: id, actorId: actor.id })
      answerCreate('3kpoll')

      await crosspostStatus(database, id)

      expect(createdRecord().text).toBe(
        `Which one?\n\nVote here: https://${TEST_DOMAIN}/@crossposter/poll`
      )
    })

    it('converts HTML poll text to plain text with paragraph breaks, entities and tag facets', async () => {
      const id = `${actor.id}/statuses/${nextId('poll-html')}`
      const pollUrl = `https://${TEST_DOMAIN}/@crossposter/poll-html`
      await database.createPoll({
        id,
        url: pollUrl,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: '<p>Best <a href="/tags/tea" class="hashtag" rel="tag">#<span>tea</span></a> &amp; coffee?</p>\n<p>Pick one</p>',
        choices: ['Tea', 'Coffee'],
        endAt: Date.now() + 60_000
      })
      await database.claimBlueskyCrosspost({ statusId: id, actorId: actor.id })
      answerCreate('3kpollhtml')

      await crosspostStatus(database, id)

      const record = createdRecord()
      expect(record.text).toBe(
        `Best #tea & coffee?\n\nPick one\n\nVote here: ${pollUrl}`
      )
      expect(record.facets).toEqual(
        expect.arrayContaining([
          {
            index: { byteStart: 5, byteEnd: 9 },
            features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'tea' }]
          }
        ])
      )
    })

    it('links a quote of a fediverse post and never embeds a Bluesky quote', async () => {
      // Quoting a Bluesky post is refused when the quote is created, so a
      // stored Bluesky quote is not embedded: it is only a URL in the text.
      const quotedActorId = (await database.upsertBlueskyActor({
        did: OTHER_DID,
        handle: 'other.bsky.social'
      })) as string
      const quoted = (await database.upsertBlueskyPost({
        uri: postUri('3kquoted', OTHER_DID),
        cid: cid('q'),
        did: OTHER_DID,
        rkey: '3kquoted',
        actorId: quotedActorId,
        text: '<p>Quoted</p>',
        createdAt: Date.now() - 1000,
        attachments: []
      }))!
      const bskyQuote = await createNote({ text: 'Look at this' })
      await database.createStatusQuote({
        statusId: bskyQuote.id,
        quotedStatusId: quoted.statusId,
        state: 'accepted'
      })
      await claim(bskyQuote)
      answerCreate('3kq1')

      await crosspostStatus(database, bskyQuote.id)

      expect(createdRecord(0)).not.toHaveProperty('embed')

      const fediversePost = await createNote({ text: 'Original', by: unlinked })
      const fediQuote = await createNote({ text: 'Quoting' })
      await database.createStatusQuote({
        statusId: fediQuote.id,
        quotedStatusId: fediversePost.id,
        state: 'accepted'
      })
      await claim(fediQuote)
      answerCreate('3kq2')

      await crosspostStatus(database, fediQuote.id)

      const record = createdRecord(1)
      expect(record.text).toBe(`Quoting\n\n${fediversePost.url}`)
      expect(record).not.toHaveProperty('embed')
    })

    it('omits the quote URL when quoting own followers-only post or a non-accepted quote', async () => {
      const followersOnly = await createNote({
        text: 'Followers secret',
        to: [`${actor.id}/followers`]
      })
      const quoteFollowers = await createNote({ text: 'Quoting my private' })
      await database.createStatusQuote({
        statusId: quoteFollowers.id,
        quotedStatusId: followersOnly.id,
        state: 'accepted'
      })
      await claim(quoteFollowers)
      answerCreate('3kqpriv')

      await crosspostStatus(database, quoteFollowers.id)

      expect(createdRecord(0).text).toBe('Quoting my private')
      expect(createdRecord(0).text).not.toContain(followersOnly.url)

      const publicPost = await createNote({ text: 'Public post', by: unlinked })
      const revokedQuote = await createNote({ text: 'Revoked quote' })
      await database.createStatusQuote({
        statusId: revokedQuote.id,
        quotedStatusId: publicPost.id,
        state: 'revoked'
      })
      await claim(revokedQuote)
      answerCreate('3kqrev')

      await crosspostStatus(database, revokedQuote.id)

      expect(createdRecord(1).text).toBe('Revoked quote')
      expect(createdRecord(1).text).not.toContain(publicPost.url)

      const pendingQuote = await createNote({ text: 'Pending quote' })
      await database.createStatusQuote({
        statusId: pendingQuote.id,
        quotedStatusId: publicPost.id,
        state: 'pending'
      })
      await claim(pendingQuote)
      answerCreate('3kqpend')

      await crosspostStatus(database, pendingQuote.id)

      expect(createdRecord(2).text).toBe('Pending quote')
      expect(createdRecord(2).text).not.toContain(publicPost.url)
    })

    describe('a quote of a post with a Bluesky copy', () => {
      // A public post of another account here whose own copy is in `state`.
      const quotedWithCopy = async (
        state: 'posted' | 'pending' | 'failed' = 'posted'
      ) => {
        const quoted = await createNote({ text: 'Quoted here', by: unlinked })
        const uri = postUri(nextId('3kcopy').replace(/-/g, ''), OTHER_DID)
        await database.claimBlueskyCrosspost({
          statusId: quoted.id,
          actorId: unlinked.id,
          did: OTHER_DID
        })
        if (state !== 'pending') {
          const attemptId = await database.beginBlueskyCrosspostAttempt({
            statusId: quoted.id
          })
          if (state === 'posted') {
            await database.markBlueskyCrosspostPosted({
              statusId: quoted.id,
              attemptId: attemptId!,
              uri,
              cid: cid('k')
            })
          } else {
            await database.markBlueskyCrosspostFailed({
              statusId: quoted.id,
              attemptId: attemptId!,
              error: 'refused'
            })
          }
        }
        return { quoted, ref: { uri, cid: cid('k') } }
      }

      // What Bluesky tells the quoting account about the quoted copy.
      const showCopy = (
        ref: { uri: string },
        viewer: Record<string, unknown> | null = {}
      ) =>
        get.mockImplementation(async (nsid: string) => {
          if (nsid !== 'app.bsky.feed.getPosts') {
            throw new Error(`unexpected ${nsid}`)
          }
          return { posts: viewer ? [{ uri: ref.uri, viewer }] : [] }
        })

      const quoting = async (
        quotedId: string,
        options: { text?: string; summary?: string } = {}
      ) => {
        const status = await createNote({
          text: options.text ?? 'Quoting it',
          ...(options.summary ? { summary: options.summary } : {})
        })
        await database.createStatusQuote({
          statusId: status.id,
          quotedStatusId: quotedId,
          state: 'accepted'
        })
        return claim(status)
      }

      it("embeds the quoted post's copy instead of linking it", async () => {
        const { quoted, ref } = await quotedWithCopy()
        const status = await quoting(quoted.id)
        showCopy(ref)
        answerCreate()

        await crosspostStatus(database, status.id)

        const record = createdRecord()
        expect(record.text).toBe('Quoting it')
        expect(record.embed).toEqual({
          $type: 'app.bsky.embed.record',
          record: ref
        })
      })

      it('puts its images beside the embedded copy', async () => {
        const { quoted, ref } = await quotedWithCopy()
        const status = await quoting(quoted.id)
        showCopy(ref)
        await createImageAttachment({ status, index: 1 })
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer: png,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord().embed).toMatchObject({
          $type: 'app.bsky.embed.recordWithMedia',
          record: { $type: 'app.bsky.embed.record', record: ref },
          media: { $type: 'app.bsky.embed.images', images: [expect.anything()] }
        })
      })

      it('links the quoted post at once when its postgate refuses quotes', async () => {
        const { quoted, ref } = await quotedWithCopy()
        const status = await quoting(quoted.id)
        showCopy(ref, { embeddingDisabled: true })
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
        expect(createdRecord()).not.toHaveProperty('embed')
      })

      it.each([
        ['Bluesky does not show the copy yet', 'missing'],
        ['Bluesky cannot be read', 'failing']
      ])(
        'waits when %s, then links the quoted post once the quote has waited too long',
        async (_case, answer) => {
          const { quoted, ref } = await quotedWithCopy()
          const status = await quoting(quoted.id)
          if (answer === 'missing') showCopy(ref, null)
          else get.mockRejectedValue(new Error('AppView down'))

          await expect(crosspostStatus(database, status.id)).rejects.toThrow(
            BLUESKY_CROSSPOST_QUOTED_NOT_READY_MESSAGE
          )
          expect(post).not.toHaveBeenCalled()

          await testDb.db
            .updateTable('bluesky_crossposts')
            .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
            .where('statusId', '=', status.id)
            .execute()
          answerCreate()

          await crosspostStatus(database, status.id)

          expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
          expect(createdRecord()).not.toHaveProperty('embed')
        }
      )

      it.each([
        [
          'a session Bluesky ended',
          new BlueskySessionEndedError(),
          BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE
        ],
        [
          'a hosted account that is off',
          new BlueskyHostedAccountInactiveError('off'),
          new BlueskyHostedAccountInactiveError('off').message
        ]
      ])(
        'fails at once with its reason on %s instead of waiting',
        async (_case, error, message) => {
          const { quoted } = await quotedWithCopy()
          const status = await quoting(quoted.id)
          get.mockRejectedValue(error)

          await crosspostStatus(database, status.id)

          expect(post).not.toHaveBeenCalled()
          expect(
            await database.getBlueskyCrosspost({ statusId: status.id })
          ).toMatchObject({ state: 'failed', error: message })
        }
      )

      it('puts its link card beside the embedded copy', async () => {
        const { quoted, ref } = await quotedWithCopy()
        const status = await quoting(quoted.id, {
          text: 'Quoting it, see https://news.test/q'
        })
        showCopy(ref)
        const getStatus = database.getStatus.bind(database)
        const spy = vi
          .spyOn(database, 'getStatus')
          .mockImplementation(async (params) => {
            const found = await getStatus(params)
            return found?.id === status.id
              ? {
                  ...found,
                  linkPreview: {
                    url: 'https://news.test/q',
                    title: 'News',
                    description: 'What happened',
                    imageUrl: null
                  }
                }
              : found
          })
        answerCreate()

        try {
          await crosspostStatus(database, status.id)
        } finally {
          spy.mockRestore()
        }

        expect(createdRecord().embed).toEqual({
          $type: 'app.bsky.embed.recordWithMedia',
          record: { $type: 'app.bsky.embed.record', record: ref },
          media: {
            $type: 'app.bsky.embed.external',
            external: {
              uri: 'https://news.test/q',
              title: 'News',
              description: 'What happened'
            }
          }
        })
      })

      it('keeps the quote in the four-image record it writes when the PDS refuses a gallery', async () => {
        const { quoted, ref } = await quotedWithCopy()
        const status = await quoting(quoted.id)
        for (let index = 0; index < 5; index++) {
          await createImageAttachment({ status, index: 70 + index })
        }
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer: png,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        showCopy(ref)
        post.mockRejectedValueOnce(
          new BlueskyRequestError(
            'com.atproto.repo.createRecord',
            400,
            'InvalidRecord'
          )
        )
        answerCreate()

        await crosspostStatus(database, status.id)

        const quote = { $type: 'app.bsky.embed.record', record: ref }
        expect(createdRecord(0).embed).toMatchObject({
          $type: 'app.bsky.embed.recordWithMedia',
          record: quote,
          media: { $type: 'app.bsky.embed.gallery' }
        })
        const fallback = createdRecord(1)
        expect(fallback.embed).toMatchObject({
          $type: 'app.bsky.embed.recordWithMedia',
          record: quote,
          media: { $type: 'app.bsky.embed.images' }
        })
        expect(fallback.embed.media.images).toHaveLength(4)
        expect(fallback.text).toBe(`Quoting it\n\n${status.url}`)
      })

      it('links a quoted post that not everyone may quote, whose copy Bluesky gates', async () => {
        const { quoted } = await quotedWithCopy()
        await database.updateStatusQuoteApprovalPolicy({
          statusId: quoted.id,
          quoteApprovalPolicy: 'followers'
        })
        const status = await quoting(quoted.id)
        answerCreate()

        await crosspostStatus(database, status.id)

        // Nothing to ask Bluesky about.
        expect(get).not.toHaveBeenCalled()
        expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
        expect(createdRecord()).not.toHaveProperty('embed')
      })

      it('links a quoted post whose copy failed', async () => {
        const { quoted } = await quotedWithCopy('failed')
        const status = await quoting(quoted.id)
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
        expect(createdRecord()).not.toHaveProperty('embed')
      })

      it('waits for a copy still being posted, then links it once the quote has waited too long', async () => {
        const { quoted } = await quotedWithCopy('pending')
        const status = await quoting(quoted.id)

        await expect(crosspostStatus(database, status.id)).rejects.toThrow(
          BLUESKY_CROSSPOST_QUOTED_NOT_READY_MESSAGE
        )
        expect(post).not.toHaveBeenCalled()

        await testDb.db
          .updateTable('bluesky_crossposts')
          .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
          .where('statusId', '=', status.id)
          .execute()
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
        expect(createdRecord()).not.toHaveProperty('embed')
      })

      it('links a copy still being posted at once when the queue runs inline', async () => {
        const { quoted } = await quotedWithCopy('pending')
        const status = await quoting(quoted.id)
        queue.runsInline = true
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord().text).toBe(`Quoting it\n\n${quoted.url}`)
      })

      it('embeds nothing behind a content warning', async () => {
        const { quoted } = await quotedWithCopy()
        const status = await quoting(quoted.id, { summary: 'Careful' })
        answerCreate()

        await crosspostStatus(database, status.id)

        expect(createdRecord()).not.toHaveProperty('embed')
      })
    })

    it('never embeds anything on a content-warning post, even with a quote', async () => {
      // A Bluesky quote would be embedded by the old path; a content warning
      // must still leave it out.
      const quotedActorId = (await database.upsertBlueskyActor({
        did: OTHER_DID,
        handle: 'other.bsky.social'
      })) as string
      const quoted = (await database.upsertBlueskyPost({
        uri: postUri('3kcwquoted', OTHER_DID),
        cid: cid('w'),
        did: OTHER_DID,
        rkey: '3kcwquoted',
        actorId: quotedActorId,
        text: '<p>Quoted</p>',
        createdAt: Date.now() - 1000,
        attachments: []
      }))!
      const status = await createNote({
        text: 'Hidden',
        summary: 'Spoilers',
        sensitive: true
      })
      await database.createStatusQuote({
        statusId: status.id,
        quotedStatusId: quoted.statusId,
        state: 'accepted'
      })
      await claim(status)
      answerCreate('3kcwquote')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.text).toBe(`Spoilers\n\n${status.url}`)
      expect(record).not.toHaveProperty('embed')
    })

    it('adds the preview card of the first link with its picture', async () => {
      const status = await claim(
        await createNote({ text: 'Read https://news.test/a' })
      )
      const getStatus = database.getStatus.bind(database)
      const spy = vi
        .spyOn(database, 'getStatus')
        .mockImplementation(async (params) => {
          const found = await getStatus(params)
          return found?.id === status.id
            ? {
                ...found,
                linkPreview: {
                  url: 'https://news.test/a',
                  title: 'News',
                  description: 'What happened',
                  imageUrl: 'https://news.test/a.png'
                }
              }
            : found
        })
      // The header lies: the bytes are a PNG, so the blob must be image/png.
      vi.mocked(safeImageFetch).mockResolvedValue(
        new Response(new Uint8Array(png), {
          headers: { 'content-type': 'image/jpeg' }
        })
      )
      answerCreate('3kcard')

      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      expect(uploadBlob).toHaveBeenCalledWith(expect.any(Buffer), 'image/png')
      expect(createdRecord().embed).toEqual({
        $type: 'app.bsky.embed.external',
        external: {
          uri: 'https://news.test/a',
          title: 'News',
          description: 'What happened',
          thumb: expect.objectContaining({ $type: 'blob' })
        }
      })
    })

    it('keeps a 1–2 MB post image unchanged while re-encoding a link preview thumbnail of the same size to at most 1 MB', async () => {
      const raw = Buffer.alloc(700 * 700 * 3)
      let state = 0x9e3779b9
      for (let i = 0; i < raw.length; i += 1) {
        state ^= state << 13
        state >>>= 0
        state ^= state >>> 17
        state ^= state << 5
        state >>>= 0
        raw[i] = state & 0xff
      }
      const midPng = await sharp(raw, {
        raw: { width: 700, height: 700, channels: 3 }
      })
        .png()
        .toBuffer()
      expect(midPng.byteLength).toBeGreaterThan(1_000_000)
      expect(midPng.byteLength).toBeLessThanOrEqual(2_000_000)

      // Post image path: up to 2,000,000 bytes passes unchanged.
      const photoStatus = await createNote({ text: 'Big photo' })
      await createImageAttachment({ status: photoStatus, index: 0 })
      await claim(photoStatus)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: midPng,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      answerCreate('3kbigphoto')
      await crosspostStatus(database, photoStatus.id)

      expect(uploadBlob).toHaveBeenCalledTimes(1)
      const [postBytes, postMime] = uploadBlob.mock.calls[0]
      expect(postMime).toBe('image/png')
      expect((postBytes as Buffer).equals(midPng)).toBe(true)

      // Link preview thumbnail path: stays capped at 1,000,000 bytes.
      uploadBlob.mockClear()
      const cardStatus = await claim(
        await createNote({ text: 'Read https://news.test/big-thumb' })
      )
      const getStatus = database.getStatus.bind(database)
      const spy = vi
        .spyOn(database, 'getStatus')
        .mockImplementation(async (params) => {
          const found = await getStatus(params)
          return found?.id === cardStatus.id
            ? {
                ...found,
                linkPreview: {
                  url: 'https://news.test/big-thumb',
                  title: 'Big thumb',
                  description: 'Over 1 MB',
                  imageUrl: 'https://news.test/big-thumb.png'
                }
              }
            : found
        })
      vi.mocked(safeImageFetch).mockResolvedValue(
        new Response(new Uint8Array(midPng), {
          headers: { 'content-type': 'image/png' }
        })
      )
      answerCreate('3kbigthumb')

      try {
        await crosspostStatus(database, cardStatus.id)
      } finally {
        spy.mockRestore()
      }

      expect(uploadBlob).toHaveBeenCalledTimes(1)
      const [thumbBytes, thumbMime] = uploadBlob.mock.calls[0]
      expect(thumbMime).toBe('image/jpeg')
      expect((thumbBytes as Buffer).byteLength).toBeLessThanOrEqual(1_000_000)
    })

    it('resolves and embeds a cached link preview before acquiring the per-actor lock', async () => {
      const url = 'https://cached.test/article'
      await database.upsertLinkPreview({
        urlHash: getHashFromString(url),
        url,
        title: 'Cached Article',
        description: 'Already in cache',
        imageUrl: null,
        fetchStatus: 'completed',
        error: null
      })
      const status = await claim(await createNote({ text: `Read ${url}` }))
      answerCreate('3kcachedcard')

      const order: string[] = []
      const originalLink = database.linkStatusLinkPreview.bind(database)
      const originalAcquire = database.acquireImportLock.bind(database)
      const linkSpy = vi
        .spyOn(database, 'linkStatusLinkPreview')
        .mockImplementation(async (params) => {
          order.push('linkStatusLinkPreview')
          return originalLink(params)
        })
      const lockSpy = vi
        .spyOn(database, 'acquireImportLock')
        .mockImplementation(async (params) => {
          order.push('acquireImportLock')
          return originalAcquire(params)
        })

      try {
        await crosspostStatus(database, status.id)
      } finally {
        linkSpy.mockRestore()
        lockSpy.mockRestore()
      }

      expect(safeRemoteFetch).not.toHaveBeenCalled()
      expect(order).toEqual(['linkStatusLinkPreview', 'acquireImportLock'])
      expect(createdRecord().embed).toEqual({
        $type: 'app.bsky.embed.external',
        external: {
          uri: url,
          title: 'Cached Article',
          description: 'Already in cache'
        }
      })
      const updated = (await database.getStatus({
        statusId: status.id,
        withReplies: false
      })) as StatusNote | null
      expect(updated?.linkPreview).toMatchObject({
        url,
        title: 'Cached Article',
        description: 'Already in cache'
      })
    })

    it('still posts without a card if link preview resolution throws', async () => {
      const status = await claim(
        await createNote({ text: 'Read https://broken.test/article' })
      )
      const spy = vi
        .spyOn(database, 'getTags')
        .mockRejectedValueOnce(new Error('tags unavailable'))
      answerCreate('3kpreviewerr')

      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      expect(createdRecord()).not.toHaveProperty('embed')
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id))
      })
    })

    it('uses parent as root without calling AppView when replying to a top-level cross-posted post', async () => {
      const parent = await claim(await createNote({ text: 'Thread start' }))
      const parentAttemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: parent.id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: parent.id,
        attemptId: parentAttemptId!,
        uri: postUri('3ktopparent'),
        cid: cid('p')
      })
      const reply = await claim(
        await createNote({ text: 'Direct reply', reply: parent.id })
      )
      answerCreate('3kdirectreply')

      await crosspostStatus(database, reply.id)

      expect(getPublicPosts).not.toHaveBeenCalled()
      expect(createdRecord().reply).toEqual({
        root: { uri: postUri('3ktopparent'), cid: cid('p') },
        parent: { uri: postUri('3ktopparent'), cid: cid('p') }
      })
    })

    it("replies in the thread of the author's own cross-posted reply using the AppView root", async () => {
      const rootPost = await createNote({ text: 'Thread start' })
      const parent = await claim(
        await createNote({ text: 'Second part', reply: rootPost.id })
      )
      const parentAttemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: parent.id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: parent.id,
        attemptId: parentAttemptId!,
        uri: postUri('3kparent'),
        cid: cid('p')
      })
      vi.mocked(getPublicPosts).mockResolvedValue([
        {
          uri: postUri('3kparent'),
          cid: cid('p'),
          author: { did: OWN_DID, handle: 'me.bsky.social' },
          record: {
            $type: 'app.bsky.feed.post',
            text: 'Second part',
            createdAt: new Date().toISOString(),
            reply: {
              root: { uri: postUri('3kroot'), cid: cid('r') },
              parent: { uri: postUri('3kroot'), cid: cid('r') }
            }
          },
          indexedAt: new Date().toISOString()
        }
      ])
      const reply = await claim(
        await createNote({ text: 'Third part', reply: parent.id })
      )
      answerCreate('3kreply')

      await crosspostStatus(database, reply.id)

      expect(createdRecord().reply).toEqual({
        root: { uri: postUri('3kroot'), cid: cid('r') },
        parent: { uri: postUri('3kparent'), cid: cid('p') }
      })
    })

    it('drops the leading self-mention and links a fediverse-only mention in a reply', async () => {
      const parent = await claim(await createNote({ text: 'Thread start' }))
      const parentAttemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: parent.id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: parent.id,
        attemptId: parentAttemptId!,
        uri: postUri('3kmentionparent'),
        cid: cid('p')
      })
      const mentioned = await createAccount(`mentioned${nextId('')}`)
      const selfMention = `@${actor.username}@${TEST_DOMAIN}`
      const otherMention = `@${mentioned.username}@${TEST_DOMAIN}`
      const reply = await claim(
        await createNote({
          text: `${selfMention} ${otherMention} hello`,
          reply: parent.id
        })
      )
      await database.createTag({
        statusId: reply.id,
        name: selfMention,
        type: 'mention',
        value: actor.id
      })
      await database.createTag({
        statusId: reply.id,
        name: otherMention,
        type: 'mention',
        value: mentioned.id
      })
      answerCreate('3kmentions')

      await crosspostStatus(database, reply.id)

      const record = createdRecord()
      expect(record.text).toBe(`${otherMention} hello`)
      expect(record.facets).toEqual([
        {
          index: {
            byteStart: 0,
            byteEnd: Buffer.byteLength(otherMention)
          },
          features: [
            {
              $type: 'app.bsky.richtext.facet#link',
              uri: `https://${TEST_DOMAIN}/@${mentioned.username}`
            }
          ]
        }
      ])
    })

    it('rewrites a bridged fediverse mention to the Bluesky handle without asking the AppView', async () => {
      const friendDid = `did:plc:${'f'.repeat(24)}`
      const bridgedActorId = `https://bsky.brid.gy/ap/${friendDid}`
      await database.createActor({
        actorId: bridgedActorId,
        username: 'friend.bsky.social',
        domain: 'bsky.brid.gy',
        publicKey: 'publicKey-bridged',
        inboxUrl: `${bridgedActorId}/inbox`,
        sharedInboxUrl: 'https://bsky.brid.gy/inbox',
        followersUrl: `${bridgedActorId}/followers`,
        createdAt: Date.now()
      })
      const mention = '@friend.bsky.social@bsky.brid.gy'
      const status = await claim(await createNote({ text: `hello ${mention}` }))
      await database.createTag({
        statusId: status.id,
        name: mention,
        type: 'mention',
        value: bridgedActorId
      })
      answerCreate('3kbridged')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.text).toBe('hello @friend.bsky.social')
      expect(getPublicProfiles).not.toHaveBeenCalled()
      expect(record.facets).toEqual([
        {
          index: {
            byteStart: 'hello '.length,
            byteEnd: 'hello @friend.bsky.social'.length
          },
          features: [
            { $type: 'app.bsky.richtext.facet#mention', did: friendDid }
          ]
        }
      ])
    })

    it('rewrites a mention of a merged fediverse profile to its Bluesky handle', async () => {
      const merged = await createAccount(`merged${nextId('')}`)
      const mergedDid = `did:plc:${'e'.repeat(24)}`
      const blueskyActorId = `https://bsky.app/profile/${mergedDid}`
      await database.upsertBlueskyActor({
        did: mergedDid,
        handle: 'merged.bsky.social'
      })
      // A merge is only followed when both actors are on the same account.
      const mergedRow = await testDb.db
        .selectFrom('actors')
        .select('accountId')
        .where('id', '=', merged.id)
        .executeTakeFirstOrThrow()
      await testDb.db
        .updateTable('actors')
        .set({ accountId: mergedRow.accountId })
        .where('id', '=', blueskyActorId)
        .execute()
      await testDb.db
        .insertInto('bluesky_profile_merges')
        .values({
          apActorId: merged.id,
          blueskyActorId,
          generation: 'generation-merge',
          createdAt: new Date()
        })
        .execute()
      const mention = `@${merged.username}@${TEST_DOMAIN}`
      const status = await claim(await createNote({ text: `hi ${mention}` }))
      await database.createTag({
        statusId: status.id,
        name: mention,
        type: 'mention',
        value: merged.id
      })
      answerCreate('3kmerged')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.text).toBe('hi @merged.bsky.social')
      expect(getPublicProfiles).not.toHaveBeenCalled()
      expect(record.facets).toEqual([
        {
          index: {
            byteStart: 'hi '.length,
            byteEnd: 'hi @merged.bsky.social'.length
          },
          features: [
            { $type: 'app.bsky.richtext.facet#mention', did: mergedDid }
          ]
        }
      ])
    })

    it('links a profile whose merge row names another account as fediverse-only', async () => {
      const merged = await createAccount(`unfit${nextId('')}`)
      const mergedDid = `did:plc:${'g'.repeat(24)}`
      const blueskyActorId = `https://bsky.app/profile/${mergedDid}`
      // The Bluesky actor stays on no account: the merge is not followed.
      await database.upsertBlueskyActor({
        did: mergedDid,
        handle: 'unfit.bsky.social'
      })
      await testDb.db
        .insertInto('bluesky_profile_merges')
        .values({
          apActorId: merged.id,
          blueskyActorId,
          generation: 'generation-unfit',
          createdAt: new Date()
        })
        .execute()
      const mention = `@${merged.username}@${TEST_DOMAIN}`
      const status = await claim(await createNote({ text: `hi ${mention}` }))
      await database.createTag({
        statusId: status.id,
        name: mention,
        type: 'mention',
        value: merged.id
      })
      answerCreate('3kunfit')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.text).toBe(`hi ${mention}`)
      expect(record.facets).toEqual([
        {
          index: {
            byteStart: 'hi '.length,
            byteEnd: Buffer.byteLength(`hi ${mention}`)
          },
          features: [
            {
              $type: 'app.bsky.richtext.facet#link',
              uri: `https://${TEST_DOMAIN}/@${merged.username}`
            }
          ]
        }
      ])
    })

    it('keeps a leading self-mention in a post that is not a reply', async () => {
      const selfMention = `@${actor.username}@${TEST_DOMAIN}`
      const status = await claim(
        await createNote({ text: `${selfMention} note to self` })
      )
      await database.createTag({
        statusId: status.id,
        name: selfMention,
        type: 'mention',
        value: actor.id
      })
      answerCreate('3kselftop')

      await crosspostStatus(database, status.id)

      // Kept, and like any mention of a Bluesky account, written as its handle.
      expect(createdRecord().text).toBe('@me.bsky.social note to self')
    })

    it('rewrites mentions before measuring the 300-character limit', async () => {
      const friendDid = `did:plc:${'h'.repeat(24)}`
      const bridgedActorId = `https://bsky.brid.gy/ap/${friendDid}`
      await database.createActor({
        actorId: bridgedActorId,
        username: 'pal.bsky.social',
        domain: 'bsky.brid.gy',
        publicKey: 'publicKey-pal',
        inboxUrl: `${bridgedActorId}/inbox`,
        sharedInboxUrl: 'https://bsky.brid.gy/inbox',
        followersUrl: `${bridgedActorId}/followers`,
        createdAt: Date.now()
      })
      const mention = '@pal.bsky.social@bsky.brid.gy'
      // 307 characters as typed, 294 once the mention becomes `@pal.bsky.social`.
      const words = 'word '.repeat(55)
      const status = await claim(
        await createNote({ text: `${words}${mention}` })
      )
      await database.createTag({
        statusId: status.id,
        name: mention,
        type: 'mention',
        value: bridgedActorId
      })
      answerCreate('3klimit')

      await crosspostStatus(database, status.id)

      expect(createdRecord().text).toBe(`${words}@pal.bsky.social`)
    })

    it('retries when replying to a cross-posted reply not yet indexed on AppView, and marks failed once stale or inline', async () => {
      const rootPost = await createNote({ text: 'Thread start' })
      const parent = await claim(
        await createNote({ text: 'Second part', reply: rootPost.id })
      )
      const parentAttemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: parent.id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: parent.id,
        attemptId: parentAttemptId!,
        uri: postUri('3kunindexed'),
        cid: cid('u')
      })
      vi.mocked(getPublicPosts).mockResolvedValue([])

      const reply = await claim(
        await createNote({ text: 'Third part', reply: parent.id })
      )

      // Fresh row on an async queue rethrows so the queue retries later.
      await expect(crosspostStatus(database, reply.id)).rejects.toThrow(
        BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE
      )
      expect(post).not.toHaveBeenCalled()
      await expect(
        database.getBlueskyCrosspost({ statusId: reply.id })
      ).resolves.toMatchObject({ state: 'pending' })

      // Once older than STALE_CROSSPOST_MS, stops retrying and marks failed
      // with a clear message instead of spinning forever or staying stuck.
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', reply.id)
        .execute()

      await crosspostStatus(database, reply.id)
      expect(post).not.toHaveBeenCalled()
      await expect(
        database.getBlueskyCrosspost({ statusId: reply.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE
      })

      // Inline queue (NoQueue) marks failed immediately with the clear message.
      const inlineReply = await claim(
        await createNote({ text: 'Inline third part', reply: parent.id })
      )
      queue.runsInline = true
      await crosspostStatus(database, inlineReply.id)
      expect(post).not.toHaveBeenCalled()
      await expect(
        database.getBlueskyCrosspost({ statusId: inlineReply.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_PARENT_NOT_READY_MESSAGE
      })
    })

    it('waits for a parent still pending or posting, and drops a reply whose parent failed', async () => {
      const parent = await claim(await createNote({ text: 'Parent' }))
      const reply = await claim(
        await createNote({ text: 'Child', reply: parent.id })
      )

      await expect(crosspostStatus(database, reply.id)).rejects.toThrow()
      await expect(
        database.getBlueskyCrosspost({ statusId: reply.id })
      ).resolves.toMatchObject({ state: 'pending' })

      // Parent actively posting must also keep the reply retrying, never drop it.
      const parentAttemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: parent.id
      })
      await expect(crosspostStatus(database, reply.id)).rejects.toThrow()
      await expect(
        database.getBlueskyCrosspost({ statusId: reply.id })
      ).resolves.toMatchObject({ state: 'pending' })

      await database.markBlueskyCrosspostFailed({
        statusId: parent.id,
        attemptId: parentAttemptId!,
        error: 'x'
      })
      await crosspostStatus(database, reply.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: reply.id })
      ).resolves.toBeNull()
      expect(post).not.toHaveBeenCalled()
    })

    it('never posts a status twice, also when a job runs again after a retry', async () => {
      const status = await claim(await createNote({ text: 'Once' }))
      answerCreate('3konce')

      await crosspostStatus(database, status.id)
      await crosspostStatus(database, status.id)
      expect(post).toHaveBeenCalledTimes(1)

      // A retry only resets a failed row: a posted one stays posted.
      await expect(
        database.resetBlueskyCrosspostForRetry({ statusId: status.id })
      ).resolves.toBe(false)
      await crosspostStatus(database, status.id)
      expect(post).toHaveBeenCalledTimes(1)
    })

    it('posts once when two jobs for the same pending row run concurrently', async () => {
      const status = await claim(await createNote({ text: 'Concurrent' }))
      answerCreate('3kconcurrent')

      // The real per-actor lock serialises them: the second run finds the row
      // posted and stops before createRecord.
      await Promise.all([
        crosspostStatus(database, status.id),
        crosspostStatus(database, status.id)
      ])

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.createRecord'
        )
      ).toHaveLength(1)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id))
      })
    })

    it("posts only once when a second attempt starts after the first's lock expired", async () => {
      const status = await claim(await createNote({ text: 'Slow PDS' }))
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      let releaseCreate!: (value: { uri: string; cid: string }) => void
      let createEntered!: () => void
      const entered = new Promise<void>((resolve) => {
        createEntered = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseCreate = resolve
            createEntered()
          })
      )
      answerCreate('3kduplicate')

      const first = crosspostStatus(database, status.id)
      await entered

      // First attempt owns the exclusive 'posting' state while createRecord runs.
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posting' })

      // Simulate the 3-minute per-actor lock TTL expiring while uploads/createRecord
      // are still in flight so a second job can take the lock immediately.
      await testDb.db
        .updateTable('fitness_import_locks')
        .set({ expiresAt: Date.now() - 1_000 })
        .execute()

      // Even if a second caller runs while the lock is expired (including if it
      // already read 'pending' before the lock), it stops without calling createRecord.
      await crosspostStatus(database, status.id)
      const originalGet = database.getBlueskyCrosspost.bind(database)
      const firstRow = await originalGet({ statusId: status.id })
      let readCount = 0
      const spy = vi
        .spyOn(database, 'getBlueskyCrosspost')
        .mockImplementation(async (params) => {
          readCount += 1
          if (readCount <= 2 && params.statusId === status.id && firstRow) {
            return { ...firstRow, state: 'pending' }
          }
          return originalGet(params)
        })
      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.createRecord'
        )
      ).toHaveLength(1)

      releaseCreate({ uri: postUri(expectedRkey), cid: cid('s') })
      await first

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.createRecord'
        )
      ).toHaveLength(1)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(expectedRkey)
      })
    })

    it('takes over a stale posting row whose worker died and posts it', async () => {
      const status = await claim(await createNote({ text: 'Crashed worker' }))
      await database.beginBlueskyCrosspostAttempt({ statusId: status.id })
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status.id)
        .execute()
      answerCreate('3krecovered')

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id))
      })
    })

    it('deletes the new record when the post was deleted while it was created', async () => {
      const status = await claim(await createNote({ text: 'Gone' }))
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      post.mockImplementationOnce(async (_nsid, body) => {
        await database.deleteBlueskyCrosspost({ statusId: status.id })
        return { uri: postUri(body.rkey as string), cid: cid('c') }
      })
      post.mockResolvedValueOnce({}) // deleteRecord

      await crosspostStatus(database, status.id)

      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: expectedRkey
      })
      // A copy a sync stored meanwhile goes too, and stays gone.
      expect(
        await database.isBlueskyRecordTombstoned({
          uri: postUri(expectedRkey)
        })
      ).toBe(true)
    })

    it('never retries createRecord and marks failed without deleting when the record cannot be recorded', async () => {
      const status = await claim(await createNote({ text: 'Unrecorded' }))
      answerCreate('3kunrecorded')
      const spy = vi
        .spyOn(database, 'markBlueskyCrosspostPosted')
        .mockRejectedValue(new Error('db write failed'))
      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.createRecord'
        )
      ).toHaveLength(1)
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
      })
    })

    it('does not delete the record or clobber the row when a stale attempt throws in markBlueskyCrosspostPosted while another attempt owns the row', async () => {
      const status = await claim(
        await createNote({ text: 'Stale markPosted throw race' })
      )
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      let resolveAttempt1!: (value: { uri: string; cid: string }) => void
      let attempt1Entered!: () => void
      const entered = new Promise<void>((resolve) => {
        attempt1Entered = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAttempt1 = resolve
            attempt1Entered()
          })
      )
      post.mockResolvedValue({}) // in case deleteRecord is erroneously called

      const attempt1 = crosspostStatus(database, status.id)
      await entered

      // Make attempt 1 stale so attempt 2 takes over ownership of the row.
      await testDb.db
        .updateTable('fitness_import_locks')
        .set({ expiresAt: Date.now() - 1_000 })
        .execute()
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status.id)
        .execute()

      const attempt2Token = await database.beginBlueskyCrosspostAttempt({
        statusId: status.id
      })
      expect(attempt2Token).toEqual(expect.any(String))

      const markPostedSpy = vi
        .spyOn(database, 'markBlueskyCrosspostPosted')
        .mockRejectedValueOnce(new Error('db write failed'))
      try {
        resolveAttempt1({ uri: postUri(expectedRkey), cid: cid('t') })
        await attempt1
      } finally {
        markPostedSpy.mockRestore()
      }

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posting',
        uri: null,
        error: null
      })
      const dbRow = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', status.id)
        .executeTakeFirst()
      expect(dbRow?.attemptId).toBe(attempt2Token)
    })

    it('skips deleting the record when a fenced attempt finds the status row gone but another row already owns that uri', async () => {
      const existing = await claim(await createNote({ text: 'Existing owner' }))
      const status = await claim(await createNote({ text: 'Colliding uri' }))
      const collidingUri = postUri(
        deterministicTid(status.createdAt, status.id)
      )
      const existingAttempt = await database.beginBlueskyCrosspostAttempt({
        statusId: existing.id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: existing.id,
        attemptId: existingAttempt!,
        uri: collidingUri,
        cid: cid('e')
      })

      // Delete this status's crosspost row while createRecord is in flight so
      // markBlueskyCrosspostPosted returns false and deleteUnownedCrosspostRecord
      // reaches the ownedByRow guard with statusRow === null.
      post.mockImplementationOnce(async (_nsid, body) => {
        await database.deleteBlueskyCrosspost({ statusId: status.id })
        return { uri: postUri(body.rkey as string), cid: cid('c') }
      })
      const byUriSpy = vi.spyOn(database, 'getBlueskyCrosspostByUri')
      try {
        await crosspostStatus(database, status.id)
        expect(byUriSpy).toHaveBeenCalledWith({ uri: collidingUri })
      } finally {
        byUriSpy.mockRestore()
      }

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toBeNull()
      await expect(
        database.getBlueskyCrosspost({ statusId: existing.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: collidingUri
      })
      // The other post's copy is left alone.
      expect(
        await database.isBlueskyRecordTombstoned({ uri: collidingUri })
      ).toBe(false)
    })

    it('deletes the deterministic record best-effort when markBlueskyCrosspostPosted throws after the row is gone', async () => {
      const status = await claim(
        await createNote({ text: 'Row gone when markPosted throws' })
      )
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      answerCreate('3kmarkthrowgone')
      const markPostedSpy = vi
        .spyOn(database, 'markBlueskyCrosspostPosted')
        .mockImplementationOnce(async () => {
          await database.deleteBlueskyCrosspost({ statusId: status.id })
          throw new Error('db write failed')
        })
      const deleteErr = new BlueskyRequestError(
        'com.atproto.repo.deleteRecord',
        503
      )
      post.mockRejectedValueOnce(deleteErr)
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
      try {
        await expect(
          crosspostStatus(database, status.id)
        ).resolves.toBeUndefined()
        expect(warnSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Could not delete a Bluesky cross-post copy',
            uri: postUri(expectedRkey),
            err: deleteErr
          })
        )
      } finally {
        warnSpy.mockRestore()
        markPostedSpy.mockRestore()
      }

      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: expectedRkey
      })
    })

    it('verifies the deterministic record before deleting it when createOrRecoverPostRecord throws after the row is gone, except on collision', async () => {
      // 1. Retryable lost answer (502) after row deleted -> release returns
      // false -> getRecord finds a foreign record -> no deleteRecord.
      const retryableStatus = await claim(
        await createNote({ text: 'Lost answer retryable row gone' })
      )
      const retryableRkey = deterministicTid(
        retryableStatus.createdAt,
        retryableStatus.id
      )
      const lostAnswer = new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        502
      )
      post.mockImplementationOnce(async () => {
        await database.deleteBlueskyCrosspost({ statusId: retryableStatus.id })
        throw lostAnswer
      })
      get.mockResolvedValueOnce({
        uri: postUri(retryableRkey),
        cid: cid('f'),
        value: {
          $type: 'app.bsky.feed.post',
          text: 'Foreign post',
          createdAt: new Date(retryableStatus.createdAt - 60_000).toISOString()
        }
      })

      await expect(crosspostStatus(database, retryableStatus.id)).rejects.toBe(
        lostAnswer
      )
      expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: retryableRkey
      })
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)

      // 2. Non-retryable failure (inline lost answer) after row deleted ->
      // markFailed returns false -> getRecord finds our own record -> delete.
      post.mockClear()
      get.mockReset()
      const permanentStatus = await claim(
        await createNote({ text: 'Lost answer permanent row gone' })
      )
      const permanentRkey = deterministicTid(
        permanentStatus.createdAt,
        permanentStatus.id
      )
      queue.runsInline = true
      post.mockImplementationOnce(async () => {
        await database.deleteBlueskyCrosspost({ statusId: permanentStatus.id })
        throw new BlueskyRequestError('com.atproto.repo.createRecord', 502)
      })
      get.mockResolvedValueOnce({
        uri: postUri(permanentRkey),
        cid: cid('f'),
        value: {
          $type: 'app.bsky.feed.post',
          text: 'Our post',
          createdAt: new Date(permanentStatus.createdAt).toISOString()
        }
      })
      post.mockResolvedValueOnce({}) // deleteRecord

      await crosspostStatus(database, permanentStatus.id)
      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: permanentRkey
      })

      // 2b. Non-retryable failure (inline lost answer) after row deleted ->
      // markFailed returns false -> getRecord finds a foreign record -> no
      // deleteRecord.
      post.mockClear()
      get.mockReset()
      const foreignInlineStatus = await claim(
        await createNote({ text: 'Lost answer inline foreign row gone' })
      )
      const foreignInlineRkey = deterministicTid(
        foreignInlineStatus.createdAt,
        foreignInlineStatus.id
      )
      queue.runsInline = true
      post.mockImplementationOnce(async () => {
        await database.deleteBlueskyCrosspost({
          statusId: foreignInlineStatus.id
        })
        throw new BlueskyRequestError('com.atproto.repo.createRecord', 502)
      })
      get.mockResolvedValueOnce({
        uri: postUri(foreignInlineRkey),
        cid: cid('f'),
        value: {
          $type: 'app.bsky.feed.post',
          text: 'Foreign post',
          createdAt: new Date(
            foreignInlineStatus.createdAt - 60_000
          ).toISOString()
        }
      })

      await crosspostStatus(database, foreignInlineStatus.id)
      expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: foreignInlineRkey
      })
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)

      // 3. getRecord fails transiently -> no deleteRecord.
      post.mockClear()
      get.mockReset()
      queue.runsInline = false
      const unreadableStatus = await claim(
        await createNote({ text: 'Lost answer unreadable row gone' })
      )
      post.mockImplementationOnce(async () => {
        await database.deleteBlueskyCrosspost({ statusId: unreadableStatus.id })
        throw new BlueskyRequestError('com.atproto.repo.createRecord', 502)
      })
      get.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.getRecord', 503)
      )

      await expect(
        crosspostStatus(database, unreadableStatus.id)
      ).rejects.toBeInstanceOf(BlueskyRequestError)
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)

      // 4. Collision error after row deleted -> MUST NOT delete the colliding foreign record.
      post.mockClear()
      get.mockReset()
      queue.runsInline = false
      const collisionStatus = await claim(
        await createNote({ text: 'Collision row gone' })
      )
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'RecordAlreadyExists'
        )
      )
      get.mockImplementationOnce(async (_nsid, params) => {
        await database.deleteBlueskyCrosspost({ statusId: collisionStatus.id })
        return {
          uri: postUri(params.rkey),
          cid: cid('f'),
          value: {
            $type: 'app.bsky.feed.post',
            text: 'Foreign post',
            createdAt: new Date(
              collisionStatus.createdAt - 60_000
            ).toISOString()
          }
        }
      })

      await crosspostStatus(database, collisionStatus.id)
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
    })

    it('drops the row when the post stops being crosspostable before the lock runs', async () => {
      const status = await claim(await createNote({ text: 'Changed' }))
      const getStatus = database.getStatus.bind(database)
      let calls = 0
      const spy = vi
        .spyOn(database, 'getStatus')
        .mockImplementation(async (params) => {
          const found = await getStatus(params)
          calls += 1
          return calls === 1 || !found
            ? found
            : { ...found, to: [`${actor.id}/followers`] }
        })
      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toBeNull()
      expect(post).not.toHaveBeenCalled()
    })

    it('drops the row when the actor can no longer act', async () => {
      const status = await claim(await createNote({ text: 'Suspended' }))
      const getActor = database.getActorFromId.bind(database)
      let calls = 0
      const spy = vi
        .spyOn(database, 'getActorFromId')
        .mockImplementation(async (params) => {
          const found = await getActor(params)
          calls += 1
          return calls === 1 || !found
            ? found
            : { ...found, suspendedAt: Date.now() }
        })
      try {
        await crosspostStatus(database, status.id)
      } finally {
        spy.mockRestore()
      }

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toBeNull()
      expect(post).not.toHaveBeenCalled()
    })

    it('marks a post failed when an image is not a format Bluesky accepts', async () => {
      const status = await createNote({ text: 'SVG' })
      await createImageAttachment({ status, index: 0 })
      await claim(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
        mimeType: 'image/svg+xml'
      } as Awaited<ReturnType<typeof readStoredImage>>)

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_IMAGE_FORMAT_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
    })

    it('posts a failed status again once it is reset for a retry', async () => {
      const status = await claim(await createNote({ text: 'Retry me' }))
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRequest'
        )
      )

      await crosspostStatus(database, status.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_FAILED_MESSAGE
      })

      await database.resetBlueskyCrosspostForRetry({ statusId: status.id })
      answerCreate('3kretry')
      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id))
      })
      expect(post).toHaveBeenCalledTimes(2)
    })

    it('rethrows a passing failure, releases back to pending with a fresh updatedAt, and marks it failed on an inline queue', async () => {
      const status = await claim(await createNote({ text: 'Busy' }))
      const oldUpdatedAt = Date.now() - 25 * 60 * 1000
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(oldUpdatedAt) })
        .where('statusId', '=', status.id)
        .execute()

      const unavailable = new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        503
      )
      post.mockRejectedValueOnce(unavailable)

      await expect(crosspostStatus(database, status.id)).rejects.toBe(
        unavailable
      )
      const released = await database.getBlueskyCrosspost({
        statusId: status.id
      })
      expect(released).toMatchObject({ state: 'pending' })
      expect(released!.updatedAt).toBeGreaterThan(oldUpdatedAt)

      // Next queue attempt can begin and succeed.
      answerCreate('3kbusy-ok')
      await crosspostStatus(database, status.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(deterministicTid(status.createdAt, status.id))
      })

      // Inline queue marks transient failures failed immediately.
      const inlineStatus = await claim(await createNote({ text: 'Inline' }))
      queue.runsInline = true
      post.mockRejectedValueOnce(unavailable)
      await crosspostStatus(database, inlineStatus.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: inlineStatus.id })
      ).resolves.toMatchObject({ state: 'failed' })
    })

    it('passes a valid, stable TID rkey to createRecord for a status', async () => {
      const status = await claim(await createNote({ text: 'Deterministic' }))
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', 502)
      )

      await expect(crosspostStatus(database, status.id)).rejects.toThrow()
      const firstRkey = createCall(0)?.rkey

      expect(typeof firstRkey).toBe('string')
      // 13 chars, base32-sortable alphabet, top bit 0 -> first char in [234567ab].
      expect(firstRkey).toMatch(
        /^[234567ab][234567abcdefghijklmnopqrstuvwxyz]{12}$/
      )

      post.mockResolvedValueOnce({ uri: postUri(firstRkey), cid: cid('d') })
      await crosspostStatus(database, status.id)

      expect(createCall(1)?.rkey).toBe(firstRkey)
    })

    it.each([
      {
        name: 'RecordAlreadyExists',
        duplicateError: new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'RecordAlreadyExists'
        )
      },
      {
        name: 'InvalidSwap',
        duplicateError: new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidSwap',
          'Record already exists'
        )
      },
      {
        name: 'InvalidRequest with already-exists message',
        duplicateError: new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRequest',
          'There is already a value at key: app.bsky.feed.post/3k'
        )
      }
    ])(
      'adopts the existing record via getRecord on retry after a lost answer ($name)',
      async ({ duplicateError }) => {
        const status = await claim(
          await createNote({ text: 'Lost answer recovery' })
        )
        const storedRecords = new Map<
          string,
          { uri: string; cid: string; value: Record<string, unknown> }
        >()

        // Simulate a PDS that commits the record on attempt 1, then drops the
        // HTTP response (502), and rejects attempt 2 with the duplicate error.
        post.mockImplementationOnce(async (_nsid, body) => {
          const rkey = body.rkey as string
          storedRecords.set(rkey, {
            uri: postUri(rkey),
            cid: cid('r'),
            value: body.record as Record<string, unknown>
          })
          throw new BlueskyRequestError('com.atproto.repo.createRecord', 502)
        })
        post.mockImplementationOnce(async (_nsid, body) => {
          const rkey = body.rkey as string
          if (storedRecords.has(rkey)) throw duplicateError
          const created = {
            uri: postUri(rkey),
            cid: cid('z'),
            value: body.record as Record<string, unknown>
          }
          storedRecords.set(rkey, created)
          return created
        })
        get.mockImplementationOnce(async (nsid, params) => {
          expect(nsid).toBe('com.atproto.repo.getRecord')
          const found = storedRecords.get(params.rkey)
          if (!found) {
            throw new BlueskyRequestError(
              'com.atproto.repo.getRecord',
              400,
              'RecordNotFound'
            )
          }
          return found
        })

        // Attempt 1: PDS committed the record, response lost -> retryable.
        await expect(crosspostStatus(database, status.id)).rejects.toThrow()
        const rkey = createCall(0)?.rkey as string
        expect(rkey).toMatch(
          /^[234567ab][234567abcdefghijklmnopqrstuvwxyz]{12}$/
        )

        // Attempt 2: createRecord reuses the same rkey, gets duplicate error,
        // getRecord recovers the existing record and marks the row posted.
        await crosspostStatus(database, status.id)

        expect(createCall(1)?.rkey).toBe(rkey)
        expect(storedRecords.size).toBe(1)
        expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
          repo: OWN_DID,
          collection: 'app.bsky.feed.post',
          rkey
        })
        await expect(
          database.getBlueskyCrosspost({ statusId: status.id })
        ).resolves.toMatchObject({
          state: 'posted',
          uri: postUri(rkey),
          cid: cid('r'),
          error: null
        })
      }
    )

    it('deletes a recovered record when the row was removed while retrying', async () => {
      const status = await claim(
        await createNote({ text: 'Removed during recovery' })
      )
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidSwap'
        )
      )
      get.mockImplementationOnce(async (_nsid, params) => {
        await database.deleteBlueskyCrosspost({ statusId: status.id })
        return {
          uri: postUri(params.rkey),
          cid: cid('m'),
          value: {
            $type: 'app.bsky.feed.post',
            text: 'Removed during recovery',
            createdAt: new Date(status.createdAt).toISOString()
          }
        }
      })
      post.mockResolvedValueOnce({}) // deleteRecord

      await crosspostStatus(database, status.id)

      const rkey = createCall(0)?.rkey as string
      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey
      })
    })

    it('marks failed when createRecord reports duplicate but getRecord returns RecordNotFound', async () => {
      const status = await claim(
        await createNote({ text: 'Missing on getRecord' })
      )
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidSwap'
        )
      )
      get.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.getRecord',
          400,
          'RecordNotFound'
        )
      )

      await crosspostStatus(database, status.id)

      expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: deterministicTid(status.createdAt, status.id)
      })
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_FAILED_MESSAGE
      })
    })

    it.each([
      {
        name: 'missing value',
        buildValue: () => undefined
      },
      {
        name: 'wrong $type',
        buildValue: (status: StatusNote) => ({
          $type: 'app.bsky.feed.like',
          text: status.text,
          createdAt: new Date(status.createdAt).toISOString()
        })
      },
      {
        name: 'mismatched createdAt',
        buildValue: (status: StatusNote) => ({
          $type: 'app.bsky.feed.post',
          text: status.text,
          createdAt: new Date(status.createdAt - 60_000).toISOString()
        })
      }
    ])(
      'refuses to adopt or delete a colliding foreign record on getRecord recovery ($name)',
      async ({ buildValue }) => {
        const status = await claim(
          await createNote({ text: 'My local status text' })
        )
        post.mockRejectedValueOnce(
          new BlueskyRequestError(
            'com.atproto.repo.createRecord',
            400,
            'RecordAlreadyExists'
          )
        )
        get.mockImplementationOnce(async (_nsid, params) => ({
          uri: postUri(params.rkey),
          cid: cid('f'),
          value: buildValue(status)
        }))

        // Must fail permanently (non-retryable: resolves rather than rejecting).
        await crosspostStatus(database, status.id)

        expect(
          post.mock.calls.filter(
            ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
          )
        ).toHaveLength(0)
        await expect(
          database.getBlueskyCrosspost({ statusId: status.id })
        ).resolves.toMatchObject({
          state: 'failed',
          uri: null,
          cid: null,
          error: BLUESKY_CROSSPOST_COLLISION_MESSAGE
        })
      }
    )

    it('adopts a recovered record with our createdAt even when the local text changed', async () => {
      const status = await claim(
        await createNote({ text: 'Edited local status text' })
      )
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'RecordAlreadyExists'
        )
      )
      get.mockImplementationOnce(async (_nsid, params) => ({
        uri: postUri(params.rkey),
        cid: cid('e'),
        value: {
          $type: 'app.bsky.feed.post',
          text: 'Original text posted before edit',
          createdAt: new Date(status.createdAt).toISOString()
        }
      }))

      await crosspostStatus(database, status.id)

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri(expectedRkey),
        cid: cid('e'),
        error: null
      })
    })

    it('rejects a fresh createRecord answer whose rkey does not match the requested TID', async () => {
      const status = await claim(await createNote({ text: 'Mismatched rkey' }))
      post.mockResolvedValueOnce({
        uri: postUri('3kwrongrkey00'),
        cid: cid('w')
      })

      await crosspostStatus(database, status.id)

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        uri: null,
        error: BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
      })
    })

    it('does not delete the shared record when a stale attempt is fenced out while attempt 2 is posting', async () => {
      const status = await claim(await createNote({ text: 'Shared TID race' }))
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      let resolveAttempt1!: (value: { uri: string; cid: string }) => void
      let attempt1Entered!: () => void
      const entered = new Promise<void>((resolve) => {
        attempt1Entered = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAttempt1 = resolve
            attempt1Entered()
          })
      )

      const attempt1 = crosspostStatus(database, status.id)
      await entered

      // Make attempt 1 stale so attempt 2 takes over the row in posting state (uri still null).
      await testDb.db
        .updateTable('fitness_import_locks')
        .set({ expiresAt: Date.now() - 1_000 })
        .execute()
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status.id)
        .execute()

      const attempt2Token = await database.beginBlueskyCrosspostAttempt({
        statusId: status.id
      })
      expect(attempt2Token).toEqual(expect.any(String))

      // Attempt 1 finishes createRecord, markBlueskyCrosspostPosted returns false,
      // and because the row still exists in posting state for attempt 2, no deleteRecord is sent.
      resolveAttempt1({ uri: postUri(expectedRkey), cid: cid('a') })
      await attempt1

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posting', uri: null, error: null })
    })

    it('does not delete the record when a fenced attempt finishes after the row is failed', async () => {
      const status = await claim(
        await createNote({ text: 'Fenced after failed' })
      )
      const expectedRkey = deterministicTid(status.createdAt, status.id)
      let resolveAttempt1!: (value: { uri: string; cid: string }) => void
      let attempt1Entered!: () => void
      const entered = new Promise<void>((resolve) => {
        attempt1Entered = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAttempt1 = resolve
            attempt1Entered()
          })
      )
      post.mockResolvedValueOnce({}) // in case deleteRecord is erroneously called

      const attempt1 = crosspostStatus(database, status.id)
      await entered

      // Make attempt 1 stale, let attempt 2 take over and fail with uri still null.
      await testDb.db
        .updateTable('fitness_import_locks')
        .set({ expiresAt: Date.now() - 1_000 })
        .execute()
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status.id)
        .execute()

      const attempt2Token = await database.beginBlueskyCrosspostAttempt({
        statusId: status.id
      })
      await database.markBlueskyCrosspostFailed({
        statusId: status.id,
        attemptId: attempt2Token!,
        error: BLUESKY_CROSSPOST_FAILED_MESSAGE
      })

      resolveAttempt1({ uri: postUri(expectedRkey), cid: cid('a') })
      await attempt1

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        uri: null,
        error: BLUESKY_CROSSPOST_FAILED_MESSAGE
      })
    })

    it.each([
      {
        name: 'an ended session',
        error: new BlueskySessionEndedError(),
        message: BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE
      },
      {
        name: 'an unexpected createRecord answer',
        answer: { uri: 'not-a-uri', cid: 'x' },
        message: BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
      },
      {
        name: 'an oversized createRecord answer',
        // A valid rkey (500 chars) makes a uri over the 512-char cap.
        answer: {
          uri: `at://${OWN_DID}/app.bsky.feed.post/${'a'.repeat(500)}`,
          cid: cid('c')
        },
        message: BLUESKY_CROSSPOST_UNEXPECTED_MESSAGE
      }
    ])('marks $name failed', async ({ error, answer, message }) => {
      const status = await claim(await createNote({ text: 'Fails' }))
      if (error) post.mockRejectedValueOnce(error)
      else post.mockResolvedValueOnce(answer)

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'failed', error: message })
    })

    it('marks it failed when the account is unlinked or the server refuses Bluesky', async () => {
      const status = await claim(await createNote({ text: 'Gated' }))
      vi.mocked(isBlueskyAllowed).mockResolvedValue(false)
      await crosspostStatus(database, status.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_NOT_ALLOWED_MESSAGE
      })

      const other = await claim(
        await createNote({ text: 'Unlinked', by: unlinked })
      )
      await crosspostStatus(database, other.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: other.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_NOT_LINKED_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
    })

    it('posts through the account the row was claimed for and records its DID', async () => {
      const status = await claim(await createNote({ text: 'Pinned' }), OWN_DID)
      answerCreate('3kpinned')

      await crosspostStatus(database, status.id)

      expect(post).toHaveBeenCalledWith(
        'com.atproto.repo.createRecord',
        expect.objectContaining({ repo: OWN_DID })
      )
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posted', did: OWN_DID })
    })

    it('pins a row written before the DID was recorded to the current account', async () => {
      const status = await claim(await createNote({ text: 'Legacy' }))
      answerCreate('3klegacy')

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posted', did: OWN_DID })
    })

    it('does not post a legacy row another writer pinned to another account first', async () => {
      const status = await claim(await createNote({ text: 'Concurrent pin' }))
      const setDid = database.setBlueskyCrosspostDid
      const pin = vi
        .spyOn(database, 'setBlueskyCrosspostDid')
        .mockImplementation(async (params) => {
          // A concurrent job pinned the row to another account between the read
          // and the write; the pin returns the DID the row now holds.
          await setDid({ ...params, did: OTHER_DID })
          return OTHER_DID
        })
      try {
        await crosspostStatus(database, status.id)
      } finally {
        pin.mockRestore()
      }

      expect(post).not.toHaveBeenCalled()
      expect(uploadBlob).not.toHaveBeenCalled()
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_ACCOUNT_CHANGED_MESSAGE,
        did: OTHER_DID
      })
    })

    it('does not post a row claimed for another account and marks it failed', async () => {
      const moved = await createAccount('movedaccount')
      await database.saveBlueskyAccount({
        actorId: moved.id,
        did: OWN_DID,
        handle: 'moved.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const status = await claim(
        await createNote({ text: 'Moved', by: moved }),
        OWN_DID
      )

      // The actor unlinks the account the post was queued for and links another.
      await database.saveBlueskyAccount({
        actorId: moved.id,
        did: OTHER_DID,
        handle: 'moved2.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      vi.mocked(getBlueskyAgent).mockResolvedValue({
        did: OTHER_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post,
        uploadBlob
      } as BlueskyAgent)

      await crosspostStatus(database, status.id)

      expect(post).not.toHaveBeenCalled()
      expect(uploadBlob).not.toHaveBeenCalled()
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_ACCOUNT_CHANGED_MESSAGE,
        did: OWN_DID
      })
    })

    it('drops the row of a post that is no longer public', async () => {
      const status = await claim(
        await createNote({ text: 'Followers', to: [`${actor.id}/followers`] })
      )

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toBeNull()
      expect(post).not.toHaveBeenCalled()
    })

    it('fences an old attempt after a stale takeover: old markPosted skips deleting the shared record and old release/markFailed leave the new owner untouched', async () => {
      // Case 1: old attempt's createRecord finishes after a new attempt took over.
      const status1 = await claim(await createNote({ text: 'Takeover posted' }))
      const expectedRkey1 = deterministicTid(status1.createdAt, status1.id)
      let resolveOldCreate!: (value: { uri: string; cid: string }) => void
      let oldEntered!: () => void
      const entered1 = new Promise<void>((resolve) => {
        oldEntered = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOldCreate = resolve
            oldEntered()
          })
      )
      const oldRun1 = crosspostStatus(database, status1.id)
      await entered1

      // Expire the per-actor lock and make the posting row stale so a new attempt takes over.
      await testDb.db
        .updateTable('fitness_import_locks')
        .set({ expiresAt: Date.now() - 1_000 })
        .execute()
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status1.id)
        .execute()

      const takeoverToken1 = await database.beginBlueskyCrosspostAttempt({
        statusId: status1.id
      })
      expect(takeoverToken1).toEqual(expect.any(String))

      // Old attempt finishes createRecord: markPosted returns false, skips
      // deleting the shared deterministic record because the status row is
      // actively owned by the takeover attempt, and leaves it untouched.
      resolveOldCreate({ uri: postUri(expectedRkey1), cid: cid('o') })
      await oldRun1

      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.deleteRecord'
        )
      ).toHaveLength(0)
      await expect(
        database.getBlueskyCrosspost({ statusId: status1.id })
      ).resolves.toMatchObject({ state: 'posting', uri: null, error: null })
      const dbRow1 = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', status1.id)
        .executeTakeFirst()
      expect(dbRow1?.attemptId).toBe(takeoverToken1)

      // Case 2: old attempt hits a transient error (503) after takeover -> release does nothing.
      const status2 = await claim(await createNote({ text: 'Takeover retry' }))
      let rejectOldTransient!: (error: unknown) => void
      let oldEntered2!: () => void
      const entered2 = new Promise<void>((resolve) => {
        oldEntered2 = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectOldTransient = reject
            oldEntered2()
          })
      )
      const oldRun2 = crosspostStatus(database, status2.id)
      await entered2

      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status2.id)
        .execute()
      const takeoverToken2 = await database.beginBlueskyCrosspostAttempt({
        statusId: status2.id
      })
      expect(takeoverToken2).toEqual(expect.any(String))

      const transientError = new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        503
      )
      rejectOldTransient(transientError)
      await expect(oldRun2).rejects.toBe(transientError)

      await expect(
        database.getBlueskyCrosspost({ statusId: status2.id })
      ).resolves.toMatchObject({ state: 'posting', error: null })
      const dbRow2 = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', status2.id)
        .executeTakeFirst()
      expect(dbRow2?.attemptId).toBe(takeoverToken2)

      // Case 3: old attempt hits a permanent error (400) after takeover -> markFailed does nothing.
      const status3 = await claim(await createNote({ text: 'Takeover fail' }))
      let rejectOldPermanent!: (error: unknown) => void
      let oldEntered3!: () => void
      const entered3 = new Promise<void>((resolve) => {
        oldEntered3 = resolve
      })
      post.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectOldPermanent = reject
            oldEntered3()
          })
      )
      const oldRun3 = crosspostStatus(database, status3.id)
      await entered3

      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
        .where('statusId', '=', status3.id)
        .execute()
      const takeoverToken3 = await database.beginBlueskyCrosspostAttempt({
        statusId: status3.id
      })
      expect(takeoverToken3).toEqual(expect.any(String))

      rejectOldPermanent(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRequest'
        )
      )
      await oldRun3

      await expect(
        database.getBlueskyCrosspost({ statusId: status3.id })
      ).resolves.toMatchObject({ state: 'posting', error: null })
      const dbRow3 = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', status3.id)
        .executeTakeFirst()
      expect(dbRow3?.attemptId).toBe(takeoverToken3)
    })

    it('leaves a posting row untouched when a non-owner failure occurs before an attempt begins', async () => {
      // Pre-lock failure: row transitions to 'posting' before isBlueskyAllowed returns false.
      const status = await claim(await createNote({ text: 'Pre-lock race' }))
      vi.mocked(isBlueskyAllowed).mockImplementationOnce(async () => {
        await database.beginBlueskyCrosspostAttempt({ statusId: status.id })
        return false
      })

      await crosspostStatus(database, status.id)

      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posting', error: null })

      // Inside-lock pre-attempt failure (getBlueskyAgent throws) when row is already 'posting'.
      const status2 = await claim(await createNote({ text: 'Agent race' }))
      const originalGet = database.getBlueskyCrosspost.bind(database)
      const initialRow = await originalGet({ statusId: status2.id })
      const getSpy = vi
        .spyOn(database, 'getBlueskyCrosspost')
        .mockImplementation(async (params) =>
          params.statusId === status2.id && initialRow
            ? { ...initialRow, state: 'pending' }
            : originalGet(params)
        )
      vi.mocked(getBlueskyAgent).mockImplementationOnce(async () => {
        await database.beginBlueskyCrosspostAttempt({ statusId: status2.id })
        throw new BlueskySessionEndedError()
      })
      try {
        await crosspostStatus(database, status2.id)
      } finally {
        getSpy.mockRestore()
      }

      await expect(
        database.getBlueskyCrosspost({ statusId: status2.id })
      ).resolves.toMatchObject({ state: 'posting', error: null })
    })

    it('cleans up or fails a stale posting row on pre-attempt exits and pre-attempt catch', async () => {
      const makeStalePosting = async (statusId: string) => {
        await database.beginBlueskyCrosspostAttempt({ statusId })
        await testDb.db
          .updateTable('bluesky_crossposts')
          .set({ updatedAt: new Date(Date.now() - 31 * 60 * 1000) })
          .where('statusId', '=', statusId)
          .execute()
      }

      // Pre-attempt non-crosspostable exit deletes the stale posting row.
      const nonPublic = await claim(
        await createNote({
          text: 'Stale followers only',
          to: [`${actor.id}/followers`]
        })
      )
      await makeStalePosting(nonPublic.id)
      await crosspostStatus(database, nonPublic.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: nonPublic.id })
      ).resolves.toBeNull()

      // Pre-attempt policy refusal marks the stale posting row failed and clears attemptId.
      const disallowed = await claim(
        await createNote({ text: 'Stale disallowed' })
      )
      await makeStalePosting(disallowed.id)
      vi.mocked(isBlueskyAllowed).mockResolvedValueOnce(false)
      await crosspostStatus(database, disallowed.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: disallowed.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_NOT_ALLOWED_MESSAGE
      })
      const disallowedRow = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', disallowed.id)
        .executeTakeFirst()
      expect(disallowedRow?.attemptId).toBeNull()

      // Pre-attempt catch (getBlueskyAgent throws before beginAttempt) marks the stale posting row failed.
      const sessionEnded = await claim(
        await createNote({ text: 'Stale session ended' })
      )
      await makeStalePosting(sessionEnded.id)
      vi.mocked(getBlueskyAgent).mockRejectedValueOnce(
        new BlueskySessionEndedError()
      )
      await crosspostStatus(database, sessionEnded.id)
      await expect(
        database.getBlueskyCrosspost({ statusId: sessionEnded.id })
      ).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE
      })
      const sessionEndedRow = await testDb.db
        .selectFrom('bluesky_crossposts')
        .select('attemptId')
        .where('statusId', '=', sessionEnded.id)
        .executeTakeFirst()
      expect(sessionEndedRow?.attemptId).toBeNull()
    })

    it('leaves a posted row intact when not-crosspostable cleanup runs after a race (outside or inside lock)', async () => {
      // Outside the lock: initial read sees 'pending', then row becomes 'posted'
      // before getStatus returns a non-public status.
      const statusOut = await claim(
        await createNote({
          text: 'Outside lock race',
          to: [`${actor.id}/followers`]
        })
      )
      const originalGetStatus = database.getStatus.bind(database)
      const outSpy = vi
        .spyOn(database, 'getStatus')
        .mockImplementationOnce(async (params) => {
          const token = await database.beginBlueskyCrosspostAttempt({
            statusId: statusOut.id
          })
          await database.markBlueskyCrosspostPosted({
            statusId: statusOut.id,
            attemptId: token!,
            uri: postUri('3koutposted'),
            cid: cid('u')
          })
          return originalGetStatus(params)
        })
      try {
        await crosspostStatus(database, statusOut.id)
      } finally {
        outSpy.mockRestore()
      }

      await expect(
        database.getBlueskyCrosspost({ statusId: statusOut.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri('3koutposted')
      })

      // Inside the lock: row becomes 'posted' after the lock's getBlueskyCrosspost
      // read, right before the not-crosspostable cleanup executes.
      const statusIn = await claim(
        await createNote({ text: 'Inside lock race' })
      )
      let getStatusCalls = 0
      const inSpy = vi
        .spyOn(database, 'getStatus')
        .mockImplementation(async (params) => {
          const found = await originalGetStatus(params)
          getStatusCalls += 1
          if (getStatusCalls === 2 && found) {
            const token = await database.beginBlueskyCrosspostAttempt({
              statusId: statusIn.id
            })
            await database.markBlueskyCrosspostPosted({
              statusId: statusIn.id,
              attemptId: token!,
              uri: postUri('3kinposted'),
              cid: cid('i')
            })
            return { ...found, to: [`${actor.id}/followers`] }
          }
          return found
        })
      try {
        await crosspostStatus(database, statusIn.id)
      } finally {
        inSpy.mockRestore()
      }

      await expect(
        database.getBlueskyCrosspost({ statusId: statusIn.id })
      ).resolves.toMatchObject({
        state: 'posted',
        uri: postUri('3kinposted')
      })
    })
  })

  describe('the stats card of an activity post', () => {
    // A processed ride on `status`, as the fitness import leaves it.
    const attachRide = async (
      status: StatusNote,
      data: { totalDistanceMeters?: number; processed?: boolean } = {}
    ) => {
      const file = await database.createFitnessFile({
        actorId: status.actorId,
        statusId: status.id,
        path: `fitness/${status.id.split('/').pop()}.fit`,
        fileName: 'ride.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 100
      })
      await database.updateFitnessFileActivityData(file!.id, {
        totalDistanceMeters: data.totalDistanceMeters ?? 42_712,
        totalDurationSeconds: 6600,
        movingTimeSeconds: 5880,
        elevationGainMeters: 486,
        activityType: 'ride',
        activityStartTime: new Date(Date.UTC(2026, 9, 8, 7, 30))
      })
      if (data.processed !== false) {
        await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
      }
    }

    const ridePost = async (
      photos: number,
      options: {
        summary?: string
        sensitive?: boolean
        totalDistanceMeters?: number
        processed?: boolean
      } = {}
    ) => {
      const status = await createNote({
        text: 'Morning loop by the river',
        ...(options.summary ? { summary: options.summary } : {}),
        ...(options.sensitive ? { sensitive: true } : {})
      })
      for (let index = 0; index < photos; index++) {
        await createImageAttachment({ status, index })
      }
      await attachRide(status, options)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      return claim(status)
    }

    const alts = (images: { alt: string }[]) => images.map((image) => image.alt)

    it('is the only image of an activity post with no photos', async () => {
      const status = await ridePost(0, { sensitive: true })
      answerCreate('3kcard')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.images')
      expect(record.embed.images).toEqual([
        {
          image: expect.objectContaining({ $type: 'blob' }),
          alt:
            'Stats card: Ride, Morning loop by the river. Distance 42.7 km, ' +
            'moving time 1 h 38 m, climbing 486 m, avg speed 26.2 km/h. ' +
            `Thu 8 Oct 2026, ${TEST_DOMAIN}.`,
          aspectRatio: { width: 1200, height: 675 }
        }
      ])
      // The card itself is never graphic media.
      expect(record).not.toHaveProperty('labels')
      expect(record.text).toBe('Morning loop by the river')
    })

    it('goes after the photos while there is room', async () => {
      const status = await ridePost(2)
      answerCreate('3kcardafter')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(record.embed.$type).toBe('app.bsky.embed.images')
      expect(alts(record.embed.images)).toEqual([
        'alt 0',
        'alt 1',
        expect.stringMatching(/^Stats card: Ride/)
      ])
    })

    it('makes a gallery of four photos, and is left out when the PDS refuses it', async () => {
      const status = await ridePost(4)
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRecord'
        )
      )
      answerCreate('3kcardgallery')

      await crosspostStatus(database, status.id)

      const gallery = createdRecord(0).embed
      expect(gallery.$type).toBe('app.bsky.embed.gallery')
      expect(alts(gallery.items)).toEqual([
        'alt 0',
        'alt 1',
        'alt 2',
        'alt 3',
        expect.stringMatching(/^Stats card: /)
      ])
      const fallback = createdRecord(1)
      expect(fallback.embed.$type).toBe('app.bsky.embed.images')
      expect(alts(fallback.embed.images)).toEqual([
        'alt 0',
        'alt 1',
        'alt 2',
        'alt 3'
      ])
      // All four photos are there, so nothing links back.
      expect(fallback.text).toBe('Morning loop by the river')
    })

    it('takes the last place of ten with nine photos', async () => {
      const status = await ridePost(9)
      answerCreate('3kcardnine')

      await crosspostStatus(database, status.id)

      const items = createdRecord().embed.items
      expect(items).toHaveLength(10)
      expect(items[9].alt).toMatch(/^Stats card: /)
    })

    it('keeps the graphic-media label of sensitive photos beside the card', async () => {
      const status = await ridePost(1, { sensitive: true })
      answerCreate('3kcardsensitive')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(alts(record.embed.images)).toEqual([
        'alt 0',
        expect.stringMatching(/^Stats card: /)
      ])
      expect(record.labels).toEqual({
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      })
    })

    it('labels a sensitive photo whose own alt reads like the card’s', async () => {
      for (const [index, distance] of [42_712, 0].entries()) {
        post.mockReset()
        const status = await createNote({
          text: 'Morning loop by the river',
          sensitive: true
        })
        await createImageAttachment({
          status,
          index: 0,
          name: 'Stats card: my own photo'
        })
        await attachRide(status, { totalDistanceMeters: distance })
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer: png,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        await claim(status)
        answerCreate(`3kcardalt${index}`)

        await crosspostStatus(database, status.id)

        const record = createdRecord()
        // With a card (a ride with a distance) and without one.
        expect(record.embed.images).toHaveLength(distance ? 2 : 1)
        expect(record.embed.images[0].alt).toBe('Stats card: my own photo')
        expect(record.labels).toEqual({
          $type: 'com.atproto.label.defs#selfLabels',
          values: [{ val: 'graphic-media' }]
        })
      }
    })

    it('follows the photos that could be read, after one that could not', async () => {
      const status = await createNote({ text: 'Morning loop by the river' })
      for (let index = 0; index < 3; index++) {
        // The second image is not the status actor's, so it is skipped.
        await createImageAttachment({
          status,
          index,
          ...(index === 1 ? { by: unlinked } : {})
        })
      }
      await attachRide(status)
      vi.mocked(readStoredImage).mockResolvedValue({
        buffer: png,
        mimeType: 'image/png'
      } as Awaited<ReturnType<typeof readStoredImage>>)
      await claim(status)
      answerCreate('3kcardskip')

      await crosspostStatus(database, status.id)

      const record = createdRecord()
      expect(alts(record.embed.images)).toEqual([
        'alt 0',
        'alt 2',
        expect.stringMatching(/^Stats card: /)
      ])
      expect(record.text).toBe(`Morning loop by the river\n\n${status.url}`)
    })

    it('posts the copy without the card when Bluesky refuses the card’s upload', async () => {
      const errorSpy = vi
        .spyOn(logger, 'error')
        .mockImplementation(() => logger)
      const status = await ridePost(1)
      const upload = uploadBlob.getMockImplementation()!
      uploadBlob.mockImplementation(async (bytes, mimeType: string) => {
        if (uploadBlob.mock.calls.length === 2) {
          throw new BlueskyRequestError(
            'com.atproto.repo.uploadBlob',
            400,
            'InvalidBlob'
          )
        }
        return upload(bytes, mimeType)
      })
      answerCreate('3kcardupload')

      await crosspostStatus(database, status.id)

      expect(alts(createdRecord().embed.images)).toEqual(['alt 0'])
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Could not add the stats card to a Bluesky copy'
        })
      )
      errorSpy.mockRestore()
    })

    it.each([
      [
        'a passing failure, so the job tries again with the card',
        new BlueskyRequestError('com.atproto.repo.uploadBlob', 502),
        'pending',
        null
      ],
      [
        'an ended session, so the copy fails with its reason',
        new BlueskySessionEndedError(),
        'failed',
        BLUESKY_CROSSPOST_SESSION_ENDED_MESSAGE
      ],
      [
        'a hosted account turned off, so the copy fails with its reason',
        new BlueskyHostedAccountInactiveError('off'),
        'failed',
        new BlueskyHostedAccountInactiveError('off').message
      ]
    ])(
      'does not post the copy without the card after %s',
      async (_case, error, state, message) => {
        const status = await ridePost(1)
        const upload = uploadBlob.getMockImplementation()!
        uploadBlob.mockImplementation(async (bytes, mimeType: string) => {
          if (uploadBlob.mock.calls.length === 2) throw error
          return upload(bytes, mimeType)
        })
        answerCreate('3kcardblip')

        const run = crosspostStatus(database, status.id)
        if (state === 'pending') await expect(run).rejects.toBe(error)
        else await run

        expect(createCall()).toBeUndefined()
        await expect(
          database.getBlueskyCrosspost({ statusId: status.id })
        ).resolves.toMatchObject({ state, error: message })
      }
    )

    it('is left out when the photos fill the copy', async () => {
      const status = await ridePost(10)
      answerCreate('3kcardfull')

      await crosspostStatus(database, status.id)

      const items = createdRecord().embed.items
      expect(items).toHaveLength(10)
      expect(
        alts(items).some((alt: string) => alt.startsWith('Stats card'))
      ).toBe(false)
      expect(uploadBlob).toHaveBeenCalledTimes(10)
    })

    it('is left out of a post with a content warning', async () => {
      const status = await ridePost(0, { summary: 'Crash report' })
      answerCreate('3kcardcw')

      await crosspostStatus(database, status.id)

      expect(createdRecord()).not.toHaveProperty('embed')
      expect(uploadBlob).not.toHaveBeenCalled()
    })

    it('is left out for an activity with no distance, or not processed', async () => {
      for (const [index, options] of [
        { totalDistanceMeters: 0 },
        { processed: false }
      ].entries()) {
        post.mockReset()
        const status = await ridePost(0, options)
        answerCreate(`3kcardnone${index}`)

        await crosspostStatus(database, status.id)

        expect(createdRecord()).not.toHaveProperty('embed')
      }
      expect(uploadBlob).not.toHaveBeenCalled()
    })

    it('posts the copy without the card when the card cannot be drawn', async () => {
      const errorSpy = vi
        .spyOn(logger, 'error')
        .mockImplementation(() => logger)
      vi.mocked(renderStatsCard).mockRejectedValueOnce(
        new Error('ENOENT: no such font')
      )
      const status = await ridePost(1)
      answerCreate('3kcardbroken')

      await crosspostStatus(database, status.id)

      expect(alts(createdRecord().embed.images)).toEqual(['alt 0'])
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Could not add the stats card to a Bluesky copy',
          statusId: status.id
        })
      )
      await expect(
        database.getBlueskyCrosspost({ statusId: status.id })
      ).resolves.toMatchObject({ state: 'posted' })
      errorSpy.mockRestore()
    })
  })

  describe('enqueueBlueskyCrosspost', () => {
    const rowOf = (status: Status) =>
      database.getBlueskyCrosspost({ statusId: status.id })

    it("claims a public post and queues its job when the account's default is on", async () => {
      const status = await createNote({ text: 'Default' })

      await enqueueBlueskyCrosspost(database, { actor, status })

      await expect(rowOf(status)).resolves.toMatchObject({
        state: 'pending',
        did: OWN_DID
      })
      expect(queue.publish).toHaveBeenCalledWith({
        id: getHashFromString(`${status.id}#bluesky-crosspost`),
        name: CROSSPOST_BLUESKY_JOB_NAME,
        data: { statusId: status.id }
      })
    })

    it('queues one job when the same status is enqueued twice', async () => {
      const status = await createNote({ text: 'Enqueued twice' })

      await enqueueBlueskyCrosspost(database, { actor, status })
      await enqueueBlueskyCrosspost(database, { actor, status })

      // The second claim finds the pending row and publishes nothing.
      expect(queue.publish).toHaveBeenCalledTimes(1)
      await expect(rowOf(status)).resolves.toMatchObject({ state: 'pending' })
    })

    it('follows the per-post switch over the default', async () => {
      const off = await createNote({ text: 'Switch off' })
      await enqueueBlueskyCrosspost(database, {
        actor,
        status: off,
        wanted: false
      })
      await expect(rowOf(off)).resolves.toBeNull()

      await database.updateBlueskyCrosspostDefault({
        actorId: actor.id,
        crosspostByDefault: false
      })
      try {
        const byDefault = await createNote({ text: 'Default off' })
        await enqueueBlueskyCrosspost(database, { actor, status: byDefault })
        await expect(rowOf(byDefault)).resolves.toBeNull()

        const on = await createNote({ text: 'Switch on' })
        await enqueueBlueskyCrosspost(database, {
          actor,
          status: on,
          wanted: true
        })
        await expect(rowOf(on)).resolves.toMatchObject({ state: 'pending' })
      } finally {
        await database.updateBlueskyCrosspostDefault({
          actorId: actor.id,
          crosspostByDefault: true
        })
      }
    })

    it('skips a post that is not public, an unlinked author, and a server that refuses Bluesky', async () => {
      const unlisted = await createNote({
        text: 'Unlisted',
        to: [`${actor.id}/followers`]
      })
      await enqueueBlueskyCrosspost(database, { actor, status: unlisted })

      const other = await createNote({ text: 'Not linked', by: unlinked })
      await enqueueBlueskyCrosspost(database, {
        actor: unlinked,
        status: other,
        wanted: true
      })

      vi.mocked(isBlueskyAllowed).mockResolvedValue(false)
      const refused = await createNote({ text: 'Refused' })
      await enqueueBlueskyCrosspost(database, { actor, status: refused })

      await expect(rowOf(unlisted)).resolves.toBeNull()
      await expect(rowOf(other)).resolves.toBeNull()
      await expect(rowOf(refused)).resolves.toBeNull()
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('marks the row failed when the job cannot be queued', async () => {
      const status = await createNote({ text: 'No queue' })
      queue.publish.mockRejectedValueOnce(new Error('queue down'))

      await enqueueBlueskyCrosspost(database, { actor, status })

      await expect(rowOf(status)).resolves.toMatchObject({
        state: 'failed',
        error: BLUESKY_CROSSPOST_QUEUE_FAILED_MESSAGE
      })
    })

    it('leaves a posting row untouched when queue publish throws after a worker already began it', async () => {
      const status = await createNote({ text: 'Queue timeout after delivery' })
      queue.publish.mockImplementationOnce(async () => {
        await database.beginBlueskyCrosspostAttempt({ statusId: status.id })
        throw new Error('queue publish timed out')
      })

      await enqueueBlueskyCrosspost(database, { actor, status })

      await expect(rowOf(status)).resolves.toMatchObject({
        state: 'posting',
        error: null
      })
    })

    it('skips a post whose actor can no longer act', async () => {
      const status = await createNote({ text: 'Suspended' })
      await enqueueBlueskyCrosspost(database, {
        actor: { ...actor, suspendedAt: Date.now() },
        status
      })

      await expect(rowOf(status)).resolves.toBeNull()
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it("queues a reply only under the author's own cross-posted post (including while posting)", async () => {
      const parent = await createNote({ text: 'Mine' })
      await enqueueBlueskyCrosspost(database, { actor, status: parent })
      const ownReply = await createNote({ text: 'Reply', reply: parent.id })
      await enqueueBlueskyCrosspost(database, { actor, status: ownReply })
      await expect(rowOf(ownReply)).resolves.toMatchObject({
        state: 'pending'
      })

      // Also while the parent is actively in the 'posting' state.
      await database.beginBlueskyCrosspostAttempt({ statusId: parent.id })
      const replyWhilePosting = await createNote({
        text: 'Reply while posting',
        reply: parent.id
      })
      await enqueueBlueskyCrosspost(database, {
        actor,
        status: replyWhilePosting
      })
      await expect(rowOf(replyWhilePosting)).resolves.toMatchObject({
        state: 'pending'
      })

      // Even when their post has a cross-post row of its own.
      const someoneElse = await claim(
        await createNote({ text: 'Theirs', by: unlinked })
      )
      const replyToOther = await createNote({
        text: 'Reply to them',
        reply: someoneElse.id
      })
      await enqueueBlueskyCrosspost(database, { actor, status: replyToOther })
      await expect(rowOf(replyToOther)).resolves.toBeNull()
    })
  })
})
