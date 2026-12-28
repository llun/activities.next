import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { POST_BLUESKY_REPLY_JOB_NAME } from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import {
  BLUESKY_NOT_ALLOWED_MESSAGE,
  isBlueskyAllowed
} from '@/lib/services/bluesky/policy'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { blueskyReplyFailedGroupKey } from '@/lib/services/bluesky/replyFailedGroupKey'
import {
  BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE,
  BLUESKY_REPLY_ACTOR_BLOCKED_MESSAGE,
  BLUESKY_REPLY_COLLISION_MESSAGE,
  BLUESKY_REPLY_IMAGE_MISSING_MESSAGE,
  BLUESKY_REPLY_NOT_LINKED_MESSAGE,
  BLUESKY_REPLY_REFUSED_MESSAGE,
  BLUESKY_REPLY_TIMED_OUT_MESSAGE,
  BLUESKY_REPLY_UNEXPECTED_MESSAGE,
  BLUESKY_REPLY_WRITE_GIVE_UP_MS,
  BLUESKY_REPLY_WRITE_REQUEUE_MS,
  BLUESKY_REPLY_WRITE_RETENTION_MS,
  PENDING_REPLY_IMAGES_TYPE,
  postPendingBlueskyReply,
  sweepBlueskyReplyWrites
} from '@/lib/services/bluesky/replyWrite'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getHashFromString } from '@/lib/utils/getHashFromString'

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

vi.mock('@/lib/services/medias/readStoredMedia', () => ({
  readStoredImage: vi.fn()
}))

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

const queue = { publish: vi.fn(), runsInline: false }
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn(() => queue) }))

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const OTHER_DID = `did:plc:${'o'.repeat(24)}`
const PARENT_DID = `did:plc:${'b'.repeat(24)}`
const PARENT_RKEY = '3kparent'
const PARENT_URI = `at://${PARENT_DID}/app.bsky.feed.post/${PARENT_RKEY}`
const CREATED_AT = '2026-12-07T08:00:00.000Z'
const cid = (letter: string) => `bafyrei${letter.repeat(52)}`
const replyUri = (rkey: string, did = OWN_DID) =>
  `at://${did}/app.bsky.feed.post/${rkey}`

let counter = 0
const nextRkey = () => `3kreply${String(++counter).padStart(4, '0')}`

const recordFor = (text: string) => ({
  $type: 'app.bsky.feed.post',
  text,
  reply: {
    root: { uri: PARENT_URI, cid: cid('p') },
    parent: { uri: PARENT_URI, cid: cid('p') }
  },
  createdAt: CREATED_AT
})

describe('Bluesky reply write job', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const authorId = blueskyActorId(OWN_DID)
  let replierId = ''
  let parentStatusId = ''
  const get = vi.fn()
  const post = vi.fn()
  const uploadBlob = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `replier@${TEST_DOMAIN}`,
      username: 'replier',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-replier',
      publicKey: 'publicKey-replier'
    })
    replierId = `https://${TEST_DOMAIN}/users/replier`
    await database.saveBlueskyAccount({
      actorId: replierId,
      did: OWN_DID,
      handle: 'me.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    await database.upsertBlueskyActor({
      did: OWN_DID,
      handle: 'me.bsky.social'
    })
    const parentActorId = (await database.upsertBlueskyActor({
      did: PARENT_DID,
      handle: 'parent.bsky.social'
    })) as string
    parentStatusId = (await database.upsertBlueskyPost({
      uri: PARENT_URI,
      cid: cid('p'),
      did: PARENT_DID,
      rkey: PARENT_RKEY,
      actorId: parentActorId,
      text: '<p>Parent</p>',
      createdAt: Date.UTC(2026, 11, 1),
      attachments: []
    }))!.statusId
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    vi.mocked(isBlueskyAllowed).mockReset().mockResolvedValue(true)
    vi.mocked(getPublicPosts).mockReset().mockResolvedValue([])
    vi.mocked(sendNotificationAlerts).mockReset()
    vi.mocked(getQueue).mockClear()
    queue.publish.mockReset().mockResolvedValue(undefined)
    get.mockReset()
    post.mockReset()
    vi.mocked(getBlueskyAgent)
      .mockReset()
      .mockResolvedValue({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post,
        uploadBlob
      } as unknown as BlueskyAgent)
    uploadBlob
      .mockReset()
      .mockImplementation(async (_bytes, mimeType: string) => ({
        $type: 'blob',
        ref: { $link: `blob-${uploadBlob.mock.calls.length}` },
        mimeType,
        size: 10
      }))
    vi.mocked(readStoredImage).mockReset()
    await testDb.db.deleteFrom('bluesky_reply_writes').execute()
    await testDb.db
      .deleteFrom('notifications')
      .where('actorId', '=', replierId)
      .execute()
  })

  const createPending = async (
    text = 'Hello Bluesky',
    extra: Record<string, unknown> = {},
    quotedStatusId?: string
  ) => {
    const rkey = nextRkey()
    const statusId = (await database.createPendingBlueskyReply({
      post: {
        uri: replyUri(rkey),
        cid: '',
        did: OWN_DID,
        rkey,
        actorId: authorId,
        text: `<p>${text}</p>`,
        createdAt: Date.parse(CREATED_AT),
        replyToStatusId: parentStatusId,
        attachments: [],
        labels: []
      },
      write: {
        actorId: replierId,
        parentStatusId,
        record: JSON.stringify({ ...recordFor(text), ...extra }),
        text
      },
      quotedStatusId
    }))!
    expect(statusId).toBe(blueskyPostId(OWN_DID, rkey))
    return { statusId, rkey, uri: replyUri(rkey), text }
  }

  const answerCreate = (letter = 'c') =>
    post.mockImplementationOnce(async (_nsid, body) => ({
      uri: replyUri((body as { rkey: string }).rkey),
      cid: cid(letter)
    }))

  const createCalls = () =>
    post.mock.calls.filter(([nsid]) => nsid === 'com.atproto.repo.createRecord')

  const failedNotifications = () =>
    testDb.db
      .selectFrom('notifications')
      .selectAll()
      .where('actorId', '=', replierId)
      .where('type', '=', 'bluesky_reply_failed')
      .execute()

  const recipientIds = async (statusId: string) =>
    (
      await testDb.db
        .selectFrom('recipients')
        .select('actorId')
        .where('statusId', '=', statusId)
        .execute()
    ).map((row) => row.actorId)

  const setTimes = (
    statusId: string,
    { createdAt, updatedAt }: { createdAt?: number; updatedAt?: number }
  ) =>
    testDb.db
      .updateTable('bluesky_reply_writes')
      .set({
        ...(createdAt !== undefined ? { createdAt: new Date(createdAt) } : {}),
        ...(updatedAt !== undefined ? { updatedAt: new Date(updatedAt) } : {})
      })
      .where('statusId', '=', statusId)
      .execute()

  const expectFailedWithNotification = async (
    statusId: string,
    error: string
  ) => {
    expect(
      await database.getStatus({ statusId, withReplies: false })
    ).toBeNull()
    expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
      state: 'failed',
      error
    })
    const notifications = await failedNotifications()
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toMatchObject({
      actorId: replierId,
      sourceActorId: replierId,
      statusId: parentStatusId,
      groupKey: blueskyReplyFailedGroupKey(statusId)
    })
    expect(sendNotificationAlerts).toHaveBeenCalledTimes(1)
    expect(sendNotificationAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: replierId,
        sourceActorId: replierId,
        statusId: parentStatusId,
        events: [
          expect.objectContaining({
            type: 'bluesky_reply_failed',
            notificationId: notifications[0].id,
            emailContent: expect.objectContaining({
              recipientEmail: `replier@${TEST_DOMAIN}`,
              subject: expect.stringContaining('was not posted to Bluesky'),
              text: expect.stringContaining(error)
            })
          })
        ]
      })
    )
  }

  const postView = (uri: string, text: string, likeCount = 0) => ({
    uri,
    cid: cid('c'),
    author: { did: OWN_DID, handle: 'me.bsky.social', displayName: 'Me' },
    record: recordFor(text),
    likeCount,
    indexedAt: '2026-12-07T08:00:01.000Z'
  })

  describe('postPendingBlueskyReply', () => {
    it('writes the stored record under its rkey, makes the reply public and drops the write row', async () => {
      const { statusId, rkey, uri, text } = await createPending('Hi there')
      answerCreate()
      vi.mocked(getPublicPosts).mockResolvedValue([postView(uri, text, 3)])

      await postPendingBlueskyReply(database, statusId)

      expect(createCalls()).toHaveLength(1)
      expect(createCalls()[0][1]).toEqual({
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey,
        record: recordFor('Hi there')
      })
      expect(
        await database.getBlueskyRecordByStatusId({ statusId })
      ).toMatchObject({ uri, cid: cid('c') })
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(getPublicPosts).toHaveBeenCalledWith([uri])
      // The AppView copy was stored over it: its counts came along.
      expect(
        await database.getStatus({ statusId, withReplies: false })
      ).toMatchObject({ totalLikes: 3 })
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      expect(await failedNotifications()).toHaveLength(0)
    })

    describe('images', () => {
      const createImage = async (index: number) => {
        const media = await database.createMedia({
          actorId: replierId,
          original: {
            path: `medias/reply-${index}.png`,
            bytes: 100,
            mimeType: 'image/png',
            metaData: { width: 4, height: 2 }
          },
          description: `Alt ${index}`
        })
        return media!.id
      }
      const pendingWithImages = async (mediaIds: string[]) =>
        createPending('Photos', {
          embed: { $type: PENDING_REPLY_IMAGES_TYPE, mediaIds }
        })
      const png = async () =>
        (await import('sharp'))
          .default({
            create: { width: 4, height: 2, channels: 3, background: '#f00' }
          })
          .png()
          .toBuffer()

      it('uploads the images and writes them as an images embed', async () => {
        const ids = [await createImage(1), await createImage(2)]
        const buffer = await png()
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        const { statusId } = await pendingWithImages(ids)
        answerCreate()

        const marked = vi.spyOn(database, 'markBlueskyReplyWritePosted')

        await postPendingBlueskyReply(database, statusId)

        expect(marked.mock.calls[0][0]).toMatchObject({ imageCount: 2 })
        marked.mockRestore()
        expect(uploadBlob).toHaveBeenCalledTimes(2)
        expect(readStoredImage).toHaveBeenCalledWith(
          database,
          'medias/reply-1.png'
        )
        const record = createCalls()[0][1].record
        expect(record.embed).toEqual({
          $type: 'app.bsky.embed.images',
          images: [
            {
              image: expect.objectContaining({ $type: 'blob' }),
              alt: 'Alt 1',
              aspectRatio: { width: 4, height: 2 }
            },
            expect.objectContaining({ alt: 'Alt 2' })
          ]
        })
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      })

      it('writes five or more as a gallery, and four when the PDS refuses it', async () => {
        const ids: string[] = []
        for (let index = 0; index < 6; index++) {
          ids.push(await createImage(10 + index))
        }
        const buffer = await png()
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        const { statusId } = await pendingWithImages(ids)
        post.mockRejectedValueOnce(
          new BlueskyRequestError(
            'com.atproto.repo.createRecord',
            400,
            'InvalidRecord'
          )
        )
        answerCreate()
        const marked = vi.spyOn(database, 'markBlueskyReplyWritePosted')

        await postPendingBlueskyReply(database, statusId)

        // The reply here keeps the four images Bluesky's copy carries.
        expect(marked).toHaveBeenCalledWith(
          expect.objectContaining({ statusId, imageCount: 4 })
        )
        marked.mockRestore()
        expect(createCalls()[0][1].record.embed).toMatchObject({
          $type: 'app.bsky.embed.gallery',
          items: expect.arrayContaining([
            expect.objectContaining({
              $type: 'app.bsky.embed.gallery#image'
            })
          ])
        })
        expect(createCalls()[0][1].record.embed.items).toHaveLength(6)
        expect(createCalls()[1][1].record.embed.$type).toBe(
          'app.bsky.embed.images'
        )
        expect(createCalls()[1][1].record.embed.images).toHaveLength(4)
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      })

      it("writes a quote's images beside the quoted post, and four of them when the PDS refuses a gallery", async () => {
        const ids: string[] = []
        for (let index = 0; index < 5; index++) {
          ids.push(await createImage(40 + index))
        }
        const buffer = await png()
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        const quote = { uri: PARENT_URI, cid: cid('p') }
        const { statusId } = await createPending('Photos', {
          embed: { $type: PENDING_REPLY_IMAGES_TYPE, mediaIds: ids, quote }
        })
        post.mockRejectedValueOnce(
          new BlueskyRequestError(
            'com.atproto.repo.createRecord',
            400,
            'InvalidRecord'
          )
        )
        answerCreate()
        const marked = vi.spyOn(database, 'markBlueskyReplyWritePosted')

        await postPendingBlueskyReply(database, statusId)

        // The images under the quote are counted, as a plain images embed's.
        expect(marked).toHaveBeenCalledWith(
          expect.objectContaining({ statusId, imageCount: 4 })
        )
        marked.mockRestore()
        const [first, second] = createCalls().map(([, body]) => body.record)
        expect(first.embed).toMatchObject({
          $type: 'app.bsky.embed.recordWithMedia',
          record: { $type: 'app.bsky.embed.record', record: quote },
          media: { $type: 'app.bsky.embed.gallery' }
        })
        expect(first.embed.media.items).toHaveLength(5)
        expect(second.embed).toMatchObject({
          $type: 'app.bsky.embed.recordWithMedia',
          record: { $type: 'app.bsky.embed.record', record: quote },
          media: { $type: 'app.bsky.embed.images' }
        })
        expect(second.embed.media.images).toHaveLength(4)
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      })

      it('gives up and tells the author when an image cannot be read', async () => {
        const id = await createImage(30)
        vi.mocked(readStoredImage).mockResolvedValue(null)
        const { statusId } = await pendingWithImages([id])

        await postPendingBlueskyReply(database, statusId)

        expect(createCalls()).toHaveLength(0)
        expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject(
          { state: 'failed', error: BLUESKY_REPLY_IMAGE_MISSING_MESSAGE }
        )
        expect(await failedNotifications()).toHaveLength(1)
      })

      it('calls the unreadable image one in a quote when a quote fails on it', async () => {
        const id = await createImage(31)
        vi.mocked(readStoredImage).mockResolvedValue(null)
        const { statusId } = await createPending('Photo quote', {
          reply: undefined,
          embed: {
            $type: PENDING_REPLY_IMAGES_TYPE,
            mediaIds: [id],
            quote: { uri: PARENT_URI, cid: cid('p') }
          }
        })

        await postPendingBlueskyReply(database, statusId)

        expect(createCalls()).toHaveLength(0)
        expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject(
          {
            state: 'failed',
            error: 'An image in this quote could not be read.'
          }
        )
      })

      it('keeps four images when it adopts the fallback an earlier attempt wrote', async () => {
        const ids: string[] = []
        for (let index = 0; index < 6; index++) {
          ids.push(await createImage(40 + index))
        }
        const buffer = await png()
        vi.mocked(readStoredImage).mockResolvedValue({
          buffer,
          mimeType: 'image/png'
        } as Awaited<ReturnType<typeof readStoredImage>>)
        const { statusId, uri, text } = await pendingWithImages(ids)
        // The gallery's rkey is taken: an earlier attempt's four-image
        // fallback landed and its answer was lost.
        post.mockRejectedValueOnce(
          new BlueskyRequestError(
            'com.atproto.repo.createRecord',
            400,
            'InvalidSwap'
          )
        )
        get.mockResolvedValueOnce({
          uri,
          cid: cid('f'),
          value: {
            ...recordFor(text),
            embed: {
              $type: 'app.bsky.embed.images',
              images: Array.from({ length: 4 }, () => ({ alt: '' }))
            }
          }
        })
        const marked = vi.spyOn(database, 'markBlueskyReplyWritePosted')

        await postPendingBlueskyReply(database, statusId)

        expect(createCalls()).toHaveLength(1)
        expect(marked).toHaveBeenCalledWith(
          expect.objectContaining({ statusId, imageCount: 4 })
        )
        marked.mockRestore()
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      })

      it('keeps four images when it gives up on an image and finds the fallback written', async () => {
        const ids: string[] = []
        for (let index = 0; index < 6; index++) {
          ids.push(await createImage(50 + index))
        }
        vi.mocked(readStoredImage).mockResolvedValue(null)
        const { statusId, uri, text } = await pendingWithImages(ids)
        get.mockResolvedValueOnce({
          uri,
          cid: cid('g'),
          value: {
            ...recordFor(text),
            embed: {
              $type: 'app.bsky.embed.images',
              images: Array.from({ length: 4 }, () => ({ alt: '' }))
            }
          }
        })
        const marked = vi.spyOn(database, 'markBlueskyReplyWritePosted')

        await postPendingBlueskyReply(database, statusId)

        expect(createCalls()).toHaveLength(0)
        expect(marked).toHaveBeenCalledWith(
          expect.objectContaining({ statusId, imageCount: 4 })
        )
        marked.mockRestore()
        expect(await failedNotifications()).toHaveLength(0)
      })

      it('adopts a reply an earlier attempt wrote although an image can no longer be read', async () => {
        const id = await createImage(31)
        vi.mocked(readStoredImage).mockResolvedValue(null)
        const { statusId, rkey, uri, text } = await pendingWithImages([id])
        get.mockResolvedValueOnce({
          uri,
          cid: cid('e'),
          value: recordFor(text)
        })

        await postPendingBlueskyReply(database, statusId)

        expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
          repo: OWN_DID,
          collection: 'app.bsky.feed.post',
          rkey
        })
        expect(createCalls()).toHaveLength(0)
        expect(
          await database.getBlueskyRecordByStatusId({ statusId })
        ).toMatchObject({ cid: cid('e') })
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
        expect(await failedNotifications()).toHaveLength(0)
      })
    })

    it('still finishes when the AppView cannot be read yet', async () => {
      const { statusId } = await createPending()
      answerCreate()
      vi.mocked(getPublicPosts).mockRejectedValue(new Error('AppView down'))

      await postPendingBlueskyReply(database, statusId)

      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
    })

    it('adopts the record an earlier attempt already wrote under the rkey', async () => {
      const { statusId, rkey, uri, text } = await createPending('Lost answer')
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidSwap'
        )
      )
      get.mockResolvedValueOnce({
        uri,
        cid: cid('d'),
        value: recordFor(text)
      })

      await postPendingBlueskyReply(database, statusId)

      expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey
      })
      expect(createCalls()).toHaveLength(1)
      expect(
        await database.getBlueskyRecordByStatusId({ statusId })
      ).toMatchObject({ cid: cid('d') })
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('never adopts a different record under the rkey', async () => {
      const { statusId, uri } = await createPending()
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          409,
          'RecordAlreadyExists'
        )
      )
      get.mockResolvedValueOnce({
        uri,
        cid: cid('d'),
        value: { ...recordFor('Not ours'), createdAt: '2020-01-01T00:00:00Z' }
      })

      await postPendingBlueskyReply(database, statusId)

      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_COLLISION_MESSAGE
      )
    })

    it('releases the claim and rethrows a retryable error', async () => {
      const { statusId } = await createPending()
      const error = new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        503,
        'Unavailable'
      )
      post.mockRejectedValueOnce(error)

      await expect(postPendingBlueskyReply(database, statusId)).rejects.toBe(
        error
      )

      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'pending',
        error: null
      })
      expect(
        await database.getStatus({ statusId, withReplies: false })
      ).toMatchObject({ to: [replierId] })
      expect(await failedNotifications()).toHaveLength(0)
      expect(sendNotificationAlerts).not.toHaveBeenCalled()

      // The queue's retry writes it.
      answerCreate()
      await postPendingBlueskyReply(database, statusId)
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
    })

    // The record is on Bluesky by then: a database error after it must never
    // remove the reply or tell its author it was not posted.
    it('keeps the reply and retries when recording an accepted write fails', async () => {
      const { statusId } = await createPending()
      answerCreate()
      const markPosted = vi
        .spyOn(database, 'markBlueskyReplyWritePosted')
        .mockRejectedValueOnce(new Error('connection reset'))

      await expect(postPendingBlueskyReply(database, statusId)).rejects.toThrow(
        'connection reset'
      )

      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'pending'
      })
      expect(
        await database.getStatus({ statusId, withReplies: false })
      ).not.toBeNull()
      expect(await failedNotifications()).toHaveLength(0)

      markPosted.mockRestore()
      answerCreate()
      await postPendingBlueskyReply(database, statusId)
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
    })

    it('retries rather than fails on a database error before writing', async () => {
      const { statusId } = await createPending()
      const getActor = vi
        .spyOn(database, 'getActorFromId')
        .mockRejectedValueOnce(new Error('database is busy'))

      await expect(postPendingBlueskyReply(database, statusId)).rejects.toThrow(
        'database is busy'
      )
      getActor.mockRestore()

      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'pending'
      })
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('fails a refused write, removes the reply and tells its author once', async () => {
      const { statusId } = await createPending()
      const error = new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        400,
        'InvalidRequest',
        'Record text too long'
      )
      post.mockRejectedValueOnce(error)

      await postPendingBlueskyReply(database, statusId)

      await expectFailedWithNotification(
        statusId,
        `${BLUESKY_REPLY_REFUSED_MESSAGE} ${error.message}`
      )

      // A repeated job finds the write failed and does nothing.
      await postPendingBlueskyReply(database, statusId)
      expect(createCalls()).toHaveLength(1)
      expect(await failedNotifications()).toHaveLength(1)
    })

    it('calls a failed quote a quote and removes its quote edge', async () => {
      const { statusId } = await createPending(
        'Quoting this',
        {
          reply: undefined,
          embed: {
            $type: 'app.bsky.embed.record',
            record: { uri: PARENT_URI, cid: cid('p') }
          }
        },
        parentStatusId
      )
      const edges = () =>
        testDb.db
          .selectFrom('status_quotes')
          .select('quotedStatusId')
          .where('statusId', '=', statusId)
          .execute()
      expect(await edges()).toEqual([{ quotedStatusId: parentStatusId }])
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRecord'
        )
      )

      await postPendingBlueskyReply(database, statusId)

      expect(await edges()).toEqual([])
      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'failed',
        error: expect.stringMatching(/^Bluesky did not accept the quote\./)
      })

      expect(sendNotificationAlerts).toHaveBeenCalledWith(
        expect.objectContaining({
          events: [
            expect.objectContaining({
              emailContent: expect.objectContaining({
                subject: expect.stringContaining(
                  'Your quote was not posted to Bluesky'
                )
              })
            })
          ]
        })
      )
    })

    it('fails when the account is no longer linked', async () => {
      const { statusId } = await createPending()
      vi.mocked(getBlueskyAgent).mockResolvedValue(null)

      await postPendingBlueskyReply(database, statusId)

      expect(post).not.toHaveBeenCalled()
      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_NOT_LINKED_MESSAGE
      )
    })

    it('fails when a different Bluesky account is linked now', async () => {
      const { statusId } = await createPending()
      vi.mocked(getBlueskyAgent).mockResolvedValue({
        did: OTHER_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post
      } as unknown as BlueskyAgent)

      await postPendingBlueskyReply(database, statusId)

      expect(post).not.toHaveBeenCalled()
      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE
      )
    })

    it('fails when its author was suspended after it was queued', async () => {
      const { statusId } = await createPending()
      await database.setActorSuspended({ actorId: replierId, suspended: true })

      try {
        await postPendingBlueskyReply(database, statusId)
      } finally {
        await database.setActorSuspended({
          actorId: replierId,
          suspended: false
        })
      }

      expect(post).not.toHaveBeenCalled()
      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'failed',
        error: BLUESKY_REPLY_ACTOR_BLOCKED_MESSAGE
      })
    })

    it('fails when the server no longer allows Bluesky', async () => {
      const { statusId } = await createPending()
      vi.mocked(isBlueskyAllowed).mockResolvedValue(false)

      await postPendingBlueskyReply(database, statusId)

      expect(post).not.toHaveBeenCalled()
      await expectFailedWithNotification(statusId, BLUESKY_NOT_ALLOWED_MESSAGE)
    })

    it('does nothing for a posted, failed or missing write', async () => {
      const posted = (await createPending()).statusId
      const postedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: posted
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: posted,
        attemptId: postedAttempt,
        cid: cid('c')
      })
      const failed = (await createPending()).statusId
      const failedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: failed
      }))!
      await database.failBlueskyReplyWrite({
        statusId: failed,
        attemptId: failedAttempt,
        error: 'Refused'
      })

      for (const statusId of [posted, failed, 'https://missing/status']) {
        await postPendingBlueskyReply(database, statusId)
      }

      expect(getBlueskyAgent).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
      expect(
        await database.getBlueskyReplyWrite({ statusId: posted })
      ).toMatchObject({ state: 'posted' })
      expect(
        await database.getBlueskyReplyWrite({ statusId: failed })
      ).toMatchObject({ state: 'failed', error: 'Refused' })
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('does nothing while another attempt holds the write', async () => {
      const { statusId } = await createPending()
      await database.beginBlueskyReplyWriteAttempt({ statusId })

      await postPendingBlueskyReply(database, statusId)

      expect(post).not.toHaveBeenCalled()
      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        state: 'posting'
      })
    })
  })

  describe('sweepBlueskyReplyWrites', () => {
    const jobId = (statusId: string, requeuedAt: number) =>
      getHashFromString(`${statusId}#bluesky-reply-write/${requeuedAt}`)

    it('queues a stale pending write again under a new job id each time', async () => {
      const { statusId } = await createPending()
      const first = Date.now()
      await setTimes(statusId, {
        updatedAt: first - BLUESKY_REPLY_WRITE_REQUEUE_MS - 1000
      })

      await sweepBlueskyReplyWrites(database, first)

      expect(queue.publish).toHaveBeenCalledTimes(1)
      expect(queue.publish).toHaveBeenLastCalledWith({
        id: jobId(statusId, first),
        name: POST_BLUESKY_REPLY_JOB_NAME,
        data: { statusId }
      })
      // Touched: a sweep right after does not queue it again.
      await sweepBlueskyReplyWrites(database, first + 1000)
      expect(queue.publish).toHaveBeenCalledTimes(1)

      const second = first + BLUESKY_REPLY_WRITE_REQUEUE_MS + 60_000
      await sweepBlueskyReplyWrites(database, second)

      expect(queue.publish).toHaveBeenCalledTimes(2)
      expect(queue.publish).toHaveBeenLastCalledWith({
        id: jobId(statusId, second),
        name: POST_BLUESKY_REPLY_JOB_NAME,
        data: { statusId }
      })
      expect(jobId(statusId, second)).not.toBe(jobId(statusId, first))
      // The first job's id, without a requeue time, differs from both.
      expect(getHashFromString(`${statusId}#bluesky-reply-write`)).not.toBe(
        jobId(statusId, first)
      )
      expect(post).not.toHaveBeenCalled()
    })

    it('leaves a fresh pending write alone', async () => {
      const { statusId } = await createPending()
      const now = Date.now()
      await setTimes(statusId, { updatedAt: now - 1000 })

      await sweepBlueskyReplyWrites(database, now)

      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('queues a posting write again only once its attempt is stale', async () => {
      const { statusId } = await createPending()
      await database.beginBlueskyReplyWriteAttempt({ statusId })
      const now = Date.now()
      await setTimes(statusId, { updatedAt: now - 3 * 60 * 1000 })

      await sweepBlueskyReplyWrites(database, now)
      expect(queue.publish).not.toHaveBeenCalled()

      await setTimes(statusId, { updatedAt: now - 6 * 60 * 1000 })
      await sweepBlueskyReplyWrites(database, now)
      expect(queue.publish).toHaveBeenCalledWith({
        id: jobId(statusId, now),
        name: POST_BLUESKY_REPLY_JOB_NAME,
        data: { statusId }
      })
    })

    it('queues a write past the give-up time as a last attempt, never writing it itself', async () => {
      const { statusId } = await createPending()
      const now = Date.now()
      await setTimes(statusId, {
        createdAt: now - BLUESKY_REPLY_WRITE_GIVE_UP_MS - 1000,
        updatedAt: now - BLUESKY_REPLY_WRITE_REQUEUE_MS - 1000
      })

      await sweepBlueskyReplyWrites(database, now)

      expect(post).not.toHaveBeenCalled()
      expect(queue.publish).toHaveBeenCalledWith({
        id: getHashFromString(`${statusId}#bluesky-reply-write/${now}/last`),
        name: POST_BLUESKY_REPLY_JOB_NAME,
        data: { statusId, lastAttempt: true }
      })
      // Touched: the next sweep waits for that job.
      await sweepBlueskyReplyWrites(database, now + 1000)
      expect(queue.publish).toHaveBeenCalledTimes(1)
    })
  })

  describe('last attempt', () => {
    it('gives up when Bluesky still cannot be reached and the PDS does not hold the reply', async () => {
      const { statusId } = await createPending()
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', 502)
      )
      get.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.getRecord',
          400,
          'RecordNotFound'
        )
      )

      await postPendingBlueskyReply(database, statusId, true)

      expect(createCalls()).toHaveLength(1)
      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_TIMED_OUT_MESSAGE
      )
    })

    it('posts it when it can', async () => {
      const { statusId } = await createPending()
      answerCreate()

      await postPendingBlueskyReply(database, statusId, true)

      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('adopts the reply the PDS already holds when the write itself times out', async () => {
      const { statusId, rkey, uri, text } = await createPending('Landed')
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', 504)
      )
      get.mockResolvedValueOnce({ uri, cid: cid('e'), value: recordFor(text) })

      await postPendingBlueskyReply(database, statusId, true)

      expect(get).toHaveBeenCalledWith('com.atproto.repo.getRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey
      })
      expect(
        await database.getBlueskyRecordByStatusId({ statusId })
      ).toMatchObject({ cid: cid('e') })
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('never adopts a different record under the rkey', async () => {
      const { statusId, uri } = await createPending()
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', 504)
      )
      get.mockResolvedValueOnce({
        uri,
        cid: cid('e'),
        value: { ...recordFor('Not ours'), createdAt: '2020-01-01T00:00:00Z' }
      })

      await postPendingBlueskyReply(database, statusId, true)

      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_TIMED_OUT_MESSAGE
      )
    })
  })

  describe('an answer this server cannot read', () => {
    it('adopts the reply when the PDS holds it', async () => {
      const { statusId, uri, text } = await createPending('Odd answer')
      post.mockResolvedValueOnce({ uri, cid: 'not a cid' })
      get.mockResolvedValueOnce({ uri, cid: cid('f'), value: recordFor(text) })

      await postPendingBlueskyReply(database, statusId)

      expect(
        await database.getBlueskyRecordByStatusId({ statusId })
      ).toMatchObject({ cid: cid('f') })
      expect(await recipientIds(statusId)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(await failedNotifications()).toHaveLength(0)
    })

    it('removes the reply and tells its author when the PDS does not hold it', async () => {
      const { statusId, uri } = await createPending()
      post.mockResolvedValueOnce({ uri, cid: 'not a cid' })
      get.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.getRecord',
          400,
          'RecordNotFound'
        )
      )

      await postPendingBlueskyReply(database, statusId)

      await expectFailedWithNotification(
        statusId,
        BLUESKY_REPLY_UNEXPECTED_MESSAGE
      )
    })
  })

  describe('sweepBlueskyReplyWrites retention', () => {
    it('prunes finished writes past their retention', async () => {
      const now = Date.now()
      const finish = async (cutoff: number) => {
        const { statusId } = await createPending()
        const attemptId = (await database.beginBlueskyReplyWriteAttempt({
          statusId
        }))!
        await database.failBlueskyReplyWrite({
          statusId,
          attemptId,
          error: 'Refused'
        })
        await setTimes(statusId, { updatedAt: cutoff })
        return statusId
      }
      const old = await finish(now - BLUESKY_REPLY_WRITE_RETENTION_MS - 1000)
      const recent = await finish(
        now - BLUESKY_REPLY_WRITE_RETENTION_MS + 60_000
      )

      await sweepBlueskyReplyWrites(database, now)

      expect(await database.getBlueskyReplyWrite({ statusId: old })).toBeNull()
      expect(
        await database.getBlueskyReplyWrite({ statusId: recent })
      ).toMatchObject({ state: 'failed' })
    })
  })
})
