import crypto from 'node:crypto'

import {
  IdempotencyConflictError,
  IdempotencyDeletedError
} from '@/lib/database/domains/idempotency/types'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { BlueskyActionError } from '@/lib/services/bluesky/actionErrors'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import {
  getPublicPosts,
  getPublicProfiles
} from '@/lib/services/bluesky/appview'
import {
  BLUESKY_NOT_ALLOWED_MESSAGE,
  isBlueskyAllowed
} from '@/lib/services/bluesky/policy'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import {
  BLUESKY_REPLY_RATE_LIMIT,
  BLUESKY_REPLY_RATE_LIMIT_MESSAGE,
  BlueskyReplyRateLimitError,
  deleteOwnBlueskyPost,
  isDeletedBlueskyReply,
  replyToBlueskyPost
} from '@/lib/services/bluesky/reply'
import { PENDING_REPLY_IMAGES_TYPE } from '@/lib/services/bluesky/replyWrite'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { getAttachmentsFromMediaIds } from '@/lib/services/statuses/mediaIds'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import {
  BLUESKY_QUOTE_DISABLED_MESSAGE,
  BLUESKY_REPLY_DISABLED_MESSAGE
} from '@/lib/utils/blueskyText'

// A merged profile's hosted account counts as public here; the hidden case is
// in fediverseMentions.test.ts.
vi.mock('@/lib/services/bluesky/hostedPublic', () => ({
  isHostedBlueskyActorPublic: vi.fn(async () => true)
}))
vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyAgent: vi.fn()
}))

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPosts: vi.fn(),
  getPublicProfiles: vi.fn()
}))

const publish = vi.hoisted(() => vi.fn())
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish })
}))

vi.mock('@/lib/services/statuses/mediaIds', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAttachmentsFromMediaIds: vi.fn()
}))

const uploadedImage = (id: string) => ({
  type: 'upload' as const,
  id,
  mediaType: 'image/png',
  url: `https://social.example/api/v1/files/medias/${id}.png`,
  width: 4,
  height: 2,
  name: `Alt ${id}`
})

vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const PARENT_DID = `did:plc:${'b'.repeat(24)}`
const ROOT_DID = `did:plc:${'c'.repeat(24)}`

const PARENT_RKEY = '3kparent'
const PARENT_URI = `at://${PARENT_DID}/app.bsky.feed.post/${PARENT_RKEY}`
const PARENT_CID = `bafyrei${'p'.repeat(52)}`
const APPVIEW_PARENT_CID = `bafyrei${'q'.repeat(52)}`

const ROOT_URI = `at://${ROOT_DID}/app.bsky.feed.post/3kroot`
const ROOT_CID = `bafyrei${'r'.repeat(52)}`

const REPLY_RKEY = '3kreply1'
const REPLY_URI = `at://${OWN_DID}/app.bsky.feed.post/${REPLY_RKEY}`
const REPLY_CID = `bafyrei${'s'.repeat(52)}`

const actor = { id: 'actor-replier', domain: 'social.example' } as Actor

type PostReply = {
  root: { uri: string; cid: string }
  parent: { uri: string; cid: string }
}

const makePostView = ({
  uri,
  cid,
  did,
  handle,
  text,
  reply,
  facets
}: {
  uri: string
  cid: string
  did: string
  handle: string
  text: string
  reply?: PostReply
  facets?: unknown[]
}) => ({
  uri,
  cid,
  author: {
    did,
    handle,
    displayName: handle
  },
  record: {
    $type: 'app.bsky.feed.post',
    text,
    ...(facets ? { facets } : {}),
    ...(reply ? { reply } : {}),
    createdAt: '2026-11-24T07:00:00.000Z'
  },
  indexedAt: '2026-11-24T07:00:01.000Z'
})

describe('Bluesky reply & delete service', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const post = vi.fn()
  const get = vi.fn()
  let parentStatusId = ''

  // The AppView answer for the parent post (the only getPublicPosts read).
  const mockParent = (
    overrides: { cid?: string; text?: string; reply?: PostReply } = {}
  ) =>
    vi.mocked(getPublicPosts).mockResolvedValueOnce([
      makePostView({
        uri: PARENT_URI,
        cid: overrides.cid ?? PARENT_CID,
        did: PARENT_DID,
        handle: 'parent.bsky.social',
        text: overrides.text ?? 'Parent post',
        reply: overrides.reply
      })
    ])

  const rkeyOf = (statusId: string) => statusId.split('/').pop() as string

  const readWrite = async (result: { stored: boolean; statusId?: string }) => {
    if (!result.stored || !result.statusId) {
      throw new Error('expected a stored reply')
    }
    const write = await database.getBlueskyReplyWrite({
      statusId: result.statusId
    })
    if (!write) throw new Error('expected a reply write row')
    return {
      statusId: result.statusId,
      write,
      record: JSON.parse(write.record) as Record<string, unknown> & {
        facets?: unknown[]
        reply?: unknown
      }
    }
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    const parentActorId = (await database.upsertBlueskyActor({
      did: PARENT_DID,
      handle: 'parent.bsky.social'
    })) as string
    const stored = (await database.upsertBlueskyPost({
      uri: PARENT_URI,
      cid: PARENT_CID,
      did: PARENT_DID,
      rkey: PARENT_RKEY,
      actorId: parentActorId,
      text: '<p>Parent post</p>',
      createdAt: Date.now() - 1000,
      attachments: []
    }))!
    parentStatusId = stored.statusId
  })

  afterAll(async () => {
    await database.destroy()
  })

  const linkAccount = (did: string) =>
    database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle: 'me.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })

  beforeEach(async () => {
    vi.mocked(isBlueskyAllowed).mockReset()
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
    vi.mocked(getBlueskyAgent).mockReset()
    vi.mocked(getPublicPosts).mockReset()
    vi.mocked(getPublicProfiles).mockReset()
    post.mockReset()
    get.mockReset()
    publish.mockReset()
    publish.mockResolvedValue(undefined)

    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did: OWN_DID,
      pdsUrl: 'https://pds.example.net/',
      get,
      post
    } as unknown as BlueskyAgent)
    vi.mocked(getPublicProfiles).mockResolvedValue([])
    await database.upsertBlueskyActor({
      did: OWN_DID,
      handle: 'me.bsky.social'
    })
    await database.deleteRateLimits({
      keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
      before: Date.now() + 24 * 60 * 60 * 1000
    })
    await linkAccount(OWN_DID)
    // Remove any previously stored reply row, and the tombstone a delete
    // test left on its URI.
    await database.deleteStatus({
      statusId: blueskyPostId(OWN_DID, REPLY_RKEY),
      actorId: blueskyActorId(OWN_DID)
    })
    // Replies stored by earlier tests, under rkeys picked at random.
    const writes = await testDb.db
      .selectFrom('bluesky_reply_writes')
      .select('statusId')
      .execute()
    for (const { statusId } of writes) {
      await database.deleteStatus({
        statusId,
        actorId: blueskyActorId(OWN_DID)
      })
    }
    await testDb.db.deleteFrom('bluesky_reply_writes').execute()
    await testDb.db.deleteFrom('bluesky_record_tombstones').execute()
  })

  describe('replyToBlueskyPost validation', () => {
    it('refuses when Bluesky is not allowed by server policy', async () => {
      vi.mocked(isBlueskyAllowed).mockResolvedValue(false)

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello'
        })
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_NOT_ALLOWED_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
    })

    it('refuses when actor has no linked Bluesky account, without looking up mentions', async () => {
      vi.mocked(getBlueskyAgent).mockResolvedValue(null)
      const lookup = vi.spyOn(database, 'getActorFromUsername')

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello @alice@remote.test'
        })
      ).rejects.toMatchObject({
        status: 422,
        message:
          'Link a Bluesky account in Settings › Other networks to reply to Bluesky posts.'
      })
      expect(lookup).not.toHaveBeenCalled()
      lookup.mockRestore()
    })

    it.each(['private', 'direct'])(
      'refuses %s visibility with 422',
      async (visibility) => {
        await expect(
          replyToBlueskyPost(database, actor, {
            parentStatusId,
            text: 'Hello',
            visibility
          })
        ).rejects.toMatchObject({
          status: 422,
          message:
            'Replies to Bluesky posts are public: Bluesky has no followers-only or direct posts.'
        })
      }
    )

    it('refuses more than ten images, other media and media that is not the actor own', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello',
          mediaIds: Array.from({ length: 11 }, (_, index) => `m${index}`)
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'A Bluesky reply takes at most 10 images.'
      })

      vi.mocked(getAttachmentsFromMediaIds).mockResolvedValueOnce(null)
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello',
          mediaIds: ['someone-else']
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'An image in this reply could not be found.'
      })

      vi.mocked(getAttachmentsFromMediaIds).mockResolvedValueOnce([
        uploadedImage('1'),
        { ...uploadedImage('2'), mediaType: 'video/mp4' }
      ])
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello',
          mediaIds: ['1', '2']
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'A Bluesky reply takes images only.'
      })
      expect(post).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    })

    it('stores up to ten images for the job to upload, shows them to the author and labels a sensitive reply', async () => {
      // Ten is the limit, so ten is still taken.
      const mediaIds = Array.from({ length: 10 }, (_, index) => `${index + 7}`)
      vi.mocked(getAttachmentsFromMediaIds).mockResolvedValueOnce(
        mediaIds.map(uploadedImage)
      )
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        // A reply of images alone is a Bluesky post too.
        text: '',
        // An id sent twice, in any spelling, is one image, and does not count
        // against the ten.
        mediaIds: [...mediaIds, mediaIds[0], `0${mediaIds[1]}`],
        sensitive: true
      })

      const { statusId, record } = await readWrite(result)
      expect(record.embed).toEqual({
        $type: PENDING_REPLY_IMAGES_TYPE,
        mediaIds
      })
      expect(record.labels).toEqual({
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      })
      const stored = await database.getStatus({
        statusId,
        currentActorId: actor.id,
        withReplies: false
      })
      const attachments =
        stored && 'attachments' in stored ? stored.attachments : []
      expect(attachments).toHaveLength(10)
      expect(attachments.slice(0, 2)).toEqual([
        expect.objectContaining({
          url: 'https://social.example/api/v1/files/medias/7.png',
          mediaType: 'image/png',
          name: 'Alt 7'
        }),
        expect.objectContaining({
          url: 'https://social.example/api/v1/files/medias/8.png'
        })
      ])
      // Linked to their media rows, so a media delete sees the reply uses them.
      const linked = await testDb.db
        .selectFrom('attachments')
        .select('mediaId')
        .where('statusId', '=', statusId)
        .orderBy('createdAt')
        .execute()
      expect(linked.map((row) => String(row.mediaId))).toEqual(mediaIds)
      expect(post).not.toHaveBeenCalled()
    })

    it('refuses polls, content warnings, empty text, and >300 graphemes', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello',
          poll: { options: ['a', 'b'], expires_in: 300 }
        })
      ).rejects.toBeInstanceOf(BlueskyActionError)

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello',
          spoilerText: 'Spoiler'
        })
      ).rejects.toBeInstanceOf(BlueskyActionError)

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: '   '
        })
      ).rejects.toBeInstanceOf(BlueskyActionError)

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'a'.repeat(301)
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'Bluesky allows 300 characters. Shorten the reply to post it.'
      })
    })

    it('counts graphemes so 300 emoji within 3000 UTF-8 bytes are accepted, and rejects over 3000 UTF-8 bytes', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          // 121 ZWJ family emoji = 121 graphemes (<= 300), but 3025 UTF-8 bytes (> 3000).
          text: '👨‍👩‍👧‍👦'.repeat(121)
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'Bluesky allows 300 characters. Shorten the reply to post it.'
      })
      expect(post).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()

      const emojiText = '🚀'.repeat(300)
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: emojiText
      })
      expect(result.stored).toBe(true)
      const { record } = await readWrite(result)
      expect(record.text).toBe(emojiText)
    })

    it('rewrites @<handle>@bsky.app mentions before counting graphemes and building facets', async () => {
      vi.mocked(getPublicProfiles).mockResolvedValue([
        { did: PARENT_DID, handle: 'parent.bsky.social' }
      ])
      // 28 chars for `@parent.bsky.social@bsky.app` + 1 space + 280 'a' = 309 graphemes before rewrite,
      // 19 chars for `@parent.bsky.social` + 1 space + 280 'a' = 300 graphemes after rewrite.
      const rawText = `@parent.bsky.social@bsky.app ${'a'.repeat(280)}`
      const rewrittenText = `@parent.bsky.social ${'a'.repeat(280)}`
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: rawText
      })
      expect(result.stored).toBe(true)
      const { write, record } = await readWrite(result)
      expect(write.text).toBe(rewrittenText)
      expect(record).toMatchObject({
        text: rewrittenText,
        facets: [
          {
            index: { byteStart: 0, byteEnd: '@parent.bsky.social'.length },
            features: [
              { $type: 'app.bsky.richtext.facet#mention', did: PARENT_DID }
            ]
          }
        ]
      })
      expect(post).not.toHaveBeenCalled()
    })

    it('links a stored fediverse mention to its profile and leaves an unknown one plain', async () => {
      const friendId = 'https://friend.example/users/alice'
      await database.createActor({
        actorId: friendId,
        username: 'alice',
        domain: 'friend.example',
        publicKey: 'publicKey-friend',
        inboxUrl: `${friendId}/inbox`,
        sharedInboxUrl: 'https://friend.example/inbox',
        followersUrl: `${friendId}/followers`,
        createdAt: Date.now()
      })
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'hi @alice@friend.example and @bob@nowhere.example'
      })

      const { record } = await readWrite(result)
      expect(record.text).toBe(
        'hi @alice@friend.example and @bob@nowhere.example'
      )
      expect(record.facets).toEqual([
        {
          index: { byteStart: 3, byteEnd: 3 + '@alice@friend.example'.length },
          features: [
            {
              $type: 'app.bsky.richtext.facet#link',
              uri: friendId
            }
          ]
        }
      ])
      expect(getPublicProfiles).not.toHaveBeenCalled()
    })

    it('reads a bare @user as an account on the author own domain', async () => {
      const carolId = 'https://social.example/users/carol'
      await database.createActor({
        actorId: carolId,
        username: 'carol',
        domain: 'social.example',
        publicKey: 'publicKey-carol',
        inboxUrl: `${carolId}/inbox`,
        sharedInboxUrl: 'https://social.example/inbox',
        followersUrl: `${carolId}/followers`,
        createdAt: Date.now()
      })
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'hi @carol'
      })

      const { record } = await readWrite(result)
      expect(record.text).toBe('hi @carol')
      expect(record.facets).toEqual([
        {
          index: { byteStart: 3, byteEnd: 3 + '@carol'.length },
          features: [{ $type: 'app.bsky.richtext.facet#link', uri: carolId }]
        }
      ])
    })

    it('keeps the typed name when its Bluesky handle would pass the limit', async () => {
      await database.createAccount({
        email: 'dana@social.example',
        username: 'dana',
        passwordHash: TEST_PASSWORD_HASH,
        domain: 'social.example',
        privateKey: 'privateKey-dana',
        publicKey: 'publicKey-dana'
      })
      const danaId = 'https://social.example/users/dana'
      const danaDid = `did:plc:${'d'.repeat(24)}`
      const danaBlueskyId = blueskyActorId(danaDid)
      await database.upsertBlueskyActor({
        did: danaDid,
        handle: 'dana-has-a-rather-long-handle.bsky.social'
      })
      const { accountId } = await testDb.db
        .selectFrom('actors')
        .select('accountId')
        .where('id', '=', danaId)
        .executeTakeFirstOrThrow()
      await testDb.db
        .updateTable('actors')
        .set({ accountId })
        .where('id', '=', danaBlueskyId)
        .execute()
      await testDb.db
        .insertInto('bluesky_profile_merges')
        .values({
          apActorId: danaId,
          blueskyActorId: danaBlueskyId,
          generation: 'generation-dana',
          createdAt: new Date()
        })
        .execute()
      mockParent()
      const mention = '@dana@social.example'
      // Exactly 300 characters as typed; the handle would make it 321.
      const text = `${'x'.repeat(300 - mention.length - 1)} ${mention}`

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text
      })

      const { record } = await readWrite(result)
      expect(record.text).toBe(text)
      expect(record.facets).toEqual([
        {
          index: { byteStart: 300 - mention.length, byteEnd: 300 },
          features: [{ $type: 'app.bsky.richtext.facet#mention', did: danaDid }]
        }
      ])
    })

    it('enforces a per-actor reply rate limit before AppView reads and throws 429', async () => {
      vi.mocked(getPublicPosts).mockResolvedValue([])
      for (let i = 0; i < BLUESKY_REPLY_RATE_LIMIT.limit; i += 1) {
        await expect(
          replyToBlueskyPost(database, actor, {
            parentStatusId,
            text: 'Hello'
          })
        ).rejects.toBeInstanceOf(BlueskyActionError)
      }
      expect(getPublicPosts).toHaveBeenCalledTimes(
        BLUESKY_REPLY_RATE_LIMIT.limit
      )

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'One too many'
        })
      ).rejects.toMatchObject({
        name: BlueskyReplyRateLimitError.name,
        status: 429,
        message: BLUESKY_REPLY_RATE_LIMIT_MESSAGE
      })
      // Did not hit AppView on the rate-limited attempt.
      expect(getPublicPosts).toHaveBeenCalledTimes(
        BLUESKY_REPLY_RATE_LIMIT.limit
      )
    })

    it('returns 404 when the parent is not a stored Bluesky post with a bluesky_records row', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId: 'https://bsky.app/profile/did:plc:missing/post/nope',
          text: 'Hello'
        })
      ).rejects.toMatchObject({ status: 404 })
    })

    it('refuses when AppView does not return the parent post', async () => {
      vi.mocked(getPublicPosts).mockResolvedValue([])

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Hello'
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'Bluesky could not find the post you are replying to.'
      })
      expect(post).not.toHaveBeenCalled()
    })
  })

  describe('replyToBlueskyPost storing and queueing', () => {
    it('queues the write only after releasing the reply lock, so an inline queue can take it', async () => {
      mockParent()
      const lockKey = `bluesky:${crypto
        .createHash('sha256')
        .update(`bluesky-reply:${actor.id}`)
        .digest('hex')}`
      const lockFreeAtPublish: boolean[] = []
      publish.mockImplementation(async () => {
        const lock = await database.acquireImportLock({ lockKey, ttlMs: 1000 })
        lockFreeAtPublish.push(Boolean(lock))
        if (lock)
          await database.releaseImportLock({ lockKey, token: lock.token })
      })

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Inline queue reply'
      })

      expect(result.stored).toBe(true)
      expect(lockFreeAtPublish).toEqual([true])
    })

    it('stores a reply to a root post with facets and langs, queues the write and does not call the PDS', async () => {
      vi.mocked(getPublicProfiles).mockResolvedValue([
        { did: PARENT_DID, handle: 'parent.bsky.social' }
      ])
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Hi @parent.bsky.social #test https://example.com',
        visibility: 'unlisted',
        language: 'en'
      })

      expect(result.stored).toBe(true)
      const { statusId, write, record } = await readWrite(result)
      expect(write).toMatchObject({
        state: 'pending',
        actorId: actor.id,
        did: OWN_DID,
        parentStatusId,
        text: 'Hi @parent.bsky.social #test https://example.com'
      })
      expect(record).toMatchObject({
        $type: 'app.bsky.feed.post',
        text: 'Hi @parent.bsky.social #test https://example.com',
        langs: ['en'],
        reply: {
          root: { uri: PARENT_URI, cid: PARENT_CID },
          parent: { uri: PARENT_URI, cid: PARENT_CID }
        }
      })
      expect(record.facets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            features: [
              { $type: 'app.bsky.richtext.facet#mention', did: PARENT_DID }
            ]
          }),
          expect.objectContaining({
            features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'test' }]
          }),
          expect.objectContaining({
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: 'https://example.com'
              }
            ]
          })
        ])
      )

      // The PDS is not called here: a queue job writes the record.
      expect(post).not.toHaveBeenCalled()
      expect(publish).toHaveBeenCalledTimes(1)
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'PostBlueskyReplyJob',
          data: { statusId }
        })
      )

      const stored = await database.getStatus({ statusId })
      expect(stored).not.toBeNull()
      expect(stored?.network).toBe('bluesky')
      expect(stored?.actorId).toBe(blueskyActorId(OWN_DID))
      if (stored && stored.type === 'Note') {
        expect(stored.reply).toBe(parentStatusId)
      }
      const recordRow = await database.getBlueskyRecordByStatusId({ statusId })
      expect(recordRow).toMatchObject({
        uri: `at://${OWN_DID}/app.bsky.feed.post/${rkeyOf(statusId)}`,
        cid: ''
      })
    })

    it('is readable by the replying actor and by nobody else', async () => {
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Only for me until it is written'
      })
      expect(result.stored).toBe(true)
      const { statusId } = await readWrite(result)

      const stored = (await database.getStatus({ statusId }))!
      expect(stored).not.toBeNull()
      expect(
        await canActorReadStatus({
          database,
          status: stored,
          currentActor: actor
        })
      ).toBe(true)
      expect(
        await canActorReadStatus({
          database,
          status: stored,
          currentActor: { id: 'actor-other', domain: 'social.example' } as Actor
        })
      ).toBe(false)
    })

    it('uses the parent post reply.root when replying to a reply', async () => {
      mockParent({
        text: 'Child post',
        reply: {
          root: { uri: ROOT_URI, cid: ROOT_CID },
          parent: { uri: ROOT_URI, cid: ROOT_CID }
        }
      })

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Nested reply'
      })

      const { record } = await readWrite(result)
      expect(record.reply).toEqual({
        root: { uri: ROOT_URI, cid: ROOT_CID },
        parent: { uri: PARENT_URI, cid: PARENT_CID }
      })
    })

    it('uses the parent cid from AppView rather than the stored bluesky_records cid', async () => {
      mockParent({ cid: APPVIEW_PARENT_CID, text: 'Fresher AppView cid' })

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Reply using AppView parent cid'
      })

      const { record } = await readWrite(result)
      expect(record.reply).toEqual({
        root: { uri: PARENT_URI, cid: APPVIEW_PARENT_CID },
        parent: { uri: PARENT_URI, cid: APPVIEW_PARENT_CID }
      })
    })

    it("stores the linked account's own actor from the AppView when this server has not seen it", async () => {
      await database.deleteActor({ actorId: blueskyActorId(OWN_DID) })
      vi.mocked(getPublicProfiles).mockResolvedValue([
        { did: OWN_DID, handle: 'me.bsky.social' }
      ])
      mockParent()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'First reply from a new account'
      })

      expect(result.stored).toBe(true)
      expect(getPublicProfiles).toHaveBeenCalledWith([OWN_DID])
      expect(
        await database.getActorFromId({ id: blueskyActorId(OWN_DID) })
      ).not.toBeNull()
    })

    it('refuses with a save error and stores nothing when the own actor cannot be stored', async () => {
      await database.deleteActor({ actorId: blueskyActorId(OWN_DID) })
      vi.mocked(getPublicProfiles).mockResolvedValue([])
      mockParent()

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Cannot be attributed'
        })
      ).rejects.toMatchObject({
        status: 422,
        message: 'Your reply could not be saved. Try again.'
      })
      expect(publish).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    })

    it('refuses with 422 and writes nothing when the viewer cannot reply', async () => {
      mockParent()
      get.mockResolvedValueOnce({
        posts: [{ uri: PARENT_URI, viewer: { replyDisabled: true } }]
      })

      await expect(
        replyToBlueskyPost(database, actor, { parentStatusId, text: 'Hello' })
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_REPLY_DISABLED_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    })

    it('refuses with 422 when Bluesky does not show the parent to the viewer', async () => {
      mockParent()
      // A block either way: getPosts leaves the post out for this viewer.
      get.mockResolvedValueOnce({ posts: [] })

      await expect(
        replyToBlueskyPost(database, actor, { parentStatusId, text: 'Hello' })
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_REPLY_DISABLED_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    })

    it('still stores the reply when the reply-limit pre-check fails', async () => {
      mockParent()
      get.mockRejectedValueOnce(new Error('pre-check down'))

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Hello'
      })
      expect(result.stored).toBe(true)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(post).not.toHaveBeenCalled()
    })

    it('still returns the stored reply when queueing it fails (the sweep retries)', async () => {
      mockParent()
      publish.mockRejectedValueOnce(new Error('queue down'))

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Queue is down'
      })
      expect(result.stored).toBe(true)
      const { write } = await readWrite(result)
      expect(write.state).toBe('pending')
    })
  })

  describe('replyToBlueskyPost quoting a Bluesky post', () => {
    const QUOTED_RKEY = '3kquoted'
    const QUOTED_URI = `at://${ROOT_DID}/app.bsky.feed.post/${QUOTED_RKEY}`
    const QUOTED_CID = `bafyrei${'u'.repeat(52)}`
    let quotedStatusId = ''

    beforeAll(async () => {
      const quotedActorId = (await database.upsertBlueskyActor({
        did: ROOT_DID,
        handle: 'quoted.bsky.social'
      })) as string
      quotedStatusId = (await database.upsertBlueskyPost({
        uri: QUOTED_URI,
        cid: QUOTED_CID,
        did: ROOT_DID,
        rkey: QUOTED_RKEY,
        actorId: quotedActorId,
        text: '<p>Worth quoting</p>',
        createdAt: Date.now() - 1000,
        attachments: []
      }))!.statusId
    })

    // The AppView answers for the parent and the quoted post, by uri.
    const mockAppView = () =>
      vi.mocked(getPublicPosts).mockImplementation(async (uris) =>
        uris.flatMap((uri) =>
          uri === PARENT_URI
            ? [
                makePostView({
                  uri: PARENT_URI,
                  cid: PARENT_CID,
                  did: PARENT_DID,
                  handle: 'parent.bsky.social',
                  text: 'Parent post'
                })
              ]
            : uri === QUOTED_URI
              ? [
                  makePostView({
                    uri: QUOTED_URI,
                    cid: QUOTED_CID,
                    did: ROOT_DID,
                    handle: 'quoted.bsky.social',
                    text: 'Worth quoting'
                  })
                ]
              : []
        )
      )

    const edgeOf = (statusId: string) =>
      testDb.db
        .selectFrom('status_quotes')
        .select(['quotedStatusId', 'state'])
        .where('statusId', '=', statusId)
        .executeTakeFirst()

    it('stores a quote with a record embed, the quote edge and the quote-inline link, replying to nothing', async () => {
      mockAppView()

      const result = await replyToBlueskyPost(database, actor, {
        quotedStatusId,
        text: 'Look at this'
      })

      const { statusId, write, record } = await readWrite(result)
      expect(record.reply).toBeUndefined()
      expect(record.embed).toEqual({
        $type: 'app.bsky.embed.record',
        record: { uri: QUOTED_URI, cid: QUOTED_CID }
      })
      // A failure notification opens the quoted post.
      expect(write.parentStatusId).toBe(quotedStatusId)
      expect(await edgeOf(statusId)).toEqual({
        quotedStatusId,
        state: 'accepted'
      })
      const stored = await database.getStatus({ statusId })
      if (!stored || stored.type !== 'Note') throw new Error('expected a note')
      expect(stored.reply).toBeFalsy()
      expect(stored.text).toContain('Look at this')
      expect(stored.text).toContain('class="quote-inline"')
      expect(stored.text).toContain(quotedStatusId)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(post).not.toHaveBeenCalled()
    })

    it('keeps the quoted post beside the images for the job to upload', async () => {
      mockAppView()
      vi.mocked(getAttachmentsFromMediaIds).mockResolvedValueOnce([
        uploadedImage('41')
      ])

      const result = await replyToBlueskyPost(database, actor, {
        quotedStatusId,
        text: 'With a photo',
        mediaIds: ['41']
      })

      const { record } = await readWrite(result)
      expect(record.embed).toEqual({
        $type: PENDING_REPLY_IMAGES_TYPE,
        mediaIds: ['41'],
        quote: { uri: QUOTED_URI, cid: QUOTED_CID }
      })
    })

    it('replies and quotes at once', async () => {
      mockAppView()

      const result = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        quotedStatusId,
        text: 'Both'
      })

      const { statusId, write, record } = await readWrite(result)
      expect(record.reply).toEqual({
        root: { uri: PARENT_URI, cid: PARENT_CID },
        parent: { uri: PARENT_URI, cid: PARENT_CID }
      })
      expect(record.embed).toEqual({
        $type: 'app.bsky.embed.record',
        record: { uri: QUOTED_URI, cid: QUOTED_CID }
      })
      expect(write.parentStatusId).toBe(parentStatusId)
      expect(await edgeOf(statusId)).toMatchObject({ quotedStatusId })
    })

    it.each([
      ['its postgate stops quotes', { viewer: { embeddingDisabled: true } }],
      ['Bluesky does not show it to the viewer', null]
    ])('refuses with 422 and stores nothing when %s', async (_case, view) => {
      mockAppView()
      get.mockResolvedValueOnce({
        posts: view ? [{ uri: QUOTED_URI, ...view }] : []
      })

      await expect(
        replyToBlueskyPost(database, actor, { quotedStatusId, text: 'Hi' })
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_QUOTE_DISABLED_MESSAGE
      })
      expect(publish).not.toHaveBeenCalled()
      expect(
        await testDb.db
          .selectFrom('bluesky_reply_writes')
          .select('statusId')
          .execute()
      ).toEqual([])
    })

    it('refuses with 422 and stores nothing when only the quoted post stops quotes', async () => {
      mockAppView()
      get.mockResolvedValueOnce({
        posts: [
          { uri: PARENT_URI, viewer: {} },
          { uri: QUOTED_URI, viewer: { embeddingDisabled: true } }
        ]
      })

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          quotedStatusId,
          text: 'Both'
        })
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_QUOTE_DISABLED_MESSAGE
      })
      expect(publish).not.toHaveBeenCalled()
    })

    it.each(['quotedStatusId', 'parentStatusId'] as const)(
      "refuses the viewer's own post still being posted, as %s, before spending the rate limit",
      async (field) => {
        mockAppView()
        const pending = await replyToBlueskyPost(database, actor, {
          quotedStatusId,
          text: 'Not on Bluesky yet'
        })
        if (!pending.stored) throw new Error('expected a stored quote')
        const consume = vi.spyOn(database, 'consumeRateLimit')
        try {
          await expect(
            replyToBlueskyPost(database, actor, {
              [field]: pending.statusId,
              text: 'Too soon'
            })
          ).rejects.toMatchObject({
            status: 422,
            message:
              'This post is still being posted to Bluesky. Try again in a moment.'
          })
          expect(consume).not.toHaveBeenCalled()
        } finally {
          consume.mockRestore()
        }
      }
    )

    it('refuses when the AppView no longer has the quoted post', async () => {
      vi.mocked(getPublicPosts).mockResolvedValue([])

      await expect(
        replyToBlueskyPost(database, actor, { quotedStatusId, text: 'Hi' })
      ).rejects.toMatchObject({
        status: 422,
        message: 'Bluesky could not find the post you are quoting.'
      })
    })

    it('answers 404 for a quoted post that is not a stored Bluesky post', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          quotedStatusId: 'https://social.example/users/x/statuses/1',
          text: 'Hi'
        })
      ).rejects.toMatchObject({ status: 404 })
    })

    // Someone else's post still being posted: the 404 comes before the
    // pending refusal, so the refusal does not tell that it exists.
    it('answers 404 for a stored Bluesky post the actor may not read, even one still being posted', async () => {
      const hiddenId = (await database.upsertBlueskyPost({
        uri: `at://${ROOT_DID}/app.bsky.feed.post/3khidden`,
        cid: '',
        did: ROOT_DID,
        rkey: '3khidden',
        actorId: (await database.upsertBlueskyActor({
          did: ROOT_DID,
          handle: 'quoted.bsky.social'
        })) as string,
        text: '<p>Only for someone else</p>',
        createdAt: Date.now(),
        attachments: [],
        addressedTo: ['https://llun.test/users/someone-else']
      }))!.statusId
      mockAppView()

      await expect(
        replyToBlueskyPost(database, actor, {
          quotedStatusId: hiddenId,
          text: 'Hi'
        })
      ).rejects.toMatchObject({ status: 404 })
      expect(publish).not.toHaveBeenCalled()
    })

    it('words its refusals as a quote', async () => {
      await expect(
        replyToBlueskyPost(database, actor, {
          quotedStatusId,
          text: 'Hi',
          visibility: 'private'
        })
      ).rejects.toMatchObject({
        message:
          'Quotes of Bluesky posts are public: Bluesky has no followers-only or direct posts.'
      })
      vi.mocked(getBlueskyAgent).mockResolvedValue(null)
      await expect(
        replyToBlueskyPost(database, actor, { quotedStatusId, text: 'Hi' })
      ).rejects.toMatchObject({
        message:
          'Link a Bluesky account in Settings › Other networks to quote Bluesky posts.'
      })
    })
  })

  describe('deleteOwnBlueskyPost', () => {
    const storeOwnPost = async () => {
      const ownActorId = (await database.upsertBlueskyActor({
        did: OWN_DID,
        handle: 'me.bsky.social'
      })) as string
      const { statusId } = (await database.upsertBlueskyPost({
        uri: REPLY_URI,
        cid: REPLY_CID,
        did: OWN_DID,
        rkey: REPLY_RKEY,
        actorId: ownActorId,
        text: '<p>My reply</p>',
        createdAt: Date.now(),
        replyToStatusId: parentStatusId,
        attachments: []
      }))!
      return statusId
    }

    it('deletes the record on the PDS and removes the local status row', async () => {
      const ownStatusId = await storeOwnPost()
      post.mockResolvedValue({})

      await deleteOwnBlueskyPost(database, actor, ownStatusId)

      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: REPLY_RKEY
      })
      expect(await database.getStatus({ statusId: ownStatusId })).toBeNull()
      // Tombstoned: a stale AppView answer does not store it again.
      expect(await database.isBlueskyRecordTombstoned({ uri: REPLY_URI })).toBe(
        true
      )
      expect(
        await database.upsertBlueskyPost({
          uri: REPLY_URI,
          cid: REPLY_CID,
          did: OWN_DID,
          rkey: REPLY_RKEY,
          actorId: blueskyActorId(OWN_DID),
          text: '<p>My reply</p>',
          createdAt: Date.now(),
          attachments: []
        })
      ).toBeNull()
    })

    it('removes the cross-post row of a fediverse post whose copy it deletes', async () => {
      const localId = `${actor.id}/statuses/copied-then-removed`
      await database.createNote({
        id: localId,
        url: localId,
        actorId: actor.id,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [],
        text: 'My post'
      })
      await database.claimBlueskyCrosspost({
        statusId: localId,
        actorId: actor.id,
        did: OWN_DID
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: localId
      })
      await database.markBlueskyCrosspostPosted({
        statusId: localId,
        attemptId: attemptId!,
        uri: REPLY_URI,
        cid: REPLY_CID
      })
      const ownStatusId = await storeOwnPost()
      post.mockResolvedValue({})

      await deleteOwnBlueskyPost(database, actor, ownStatusId)

      expect(await database.getStatus({ statusId: ownStatusId })).toBeNull()
      expect(await database.getBlueskyCrosspost({ statusId: localId })).toBe(
        null
      )
      expect(await database.getStatus({ statusId: localId })).not.toBeNull()
    })

    it("keeps another profile's cross-post row of the same uri", async () => {
      const otherId = 'https://other.test/users/someone-else'
      const localId = `${otherId}/statuses/not-mine`
      await database.claimBlueskyCrosspost({
        statusId: localId,
        actorId: otherId,
        did: OWN_DID
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: localId
      })
      await database.markBlueskyCrosspostPosted({
        statusId: localId,
        attemptId: attemptId!,
        uri: REPLY_URI,
        cid: REPLY_CID
      })
      const ownStatusId = await storeOwnPost()
      post.mockResolvedValue({})

      await deleteOwnBlueskyPost(database, actor, ownStatusId)

      expect(await database.getStatus({ statusId: ownStatusId })).toBeNull()
      expect(
        await database.getBlueskyCrosspost({ statusId: localId })
      ).not.toBeNull()
      await database.deleteBlueskyCrosspost({ statusId: localId })
    })

    it('tolerates RecordNotFound from the PDS and still deletes the local row', async () => {
      const ownStatusId = await storeOwnPost()
      post.mockRejectedValue(
        new BlueskyRequestError(
          'com.atproto.repo.deleteRecord',
          400,
          'RecordNotFound'
        )
      )

      await deleteOwnBlueskyPost(database, actor, ownStatusId)

      expect(await database.getStatus({ statusId: ownStatusId })).toBeNull()
    })

    it('propagates non-RecordNotFound PDS errors and keeps the local row', async () => {
      const ownStatusId = await storeOwnPost()
      post.mockRejectedValue(
        new BlueskyRequestError('com.atproto.repo.deleteRecord', 503)
      )

      await expect(
        deleteOwnBlueskyPost(database, actor, ownStatusId)
      ).rejects.toBeInstanceOf(BlueskyRequestError)
      expect(await database.getStatus({ statusId: ownStatusId })).not.toBeNull()
    })

    it('refuses to delete another Bluesky account post', async () => {
      await expect(
        deleteOwnBlueskyPost(database, actor, parentStatusId)
      ).rejects.toBeInstanceOf(BlueskyActionError)
      expect(post).not.toHaveBeenCalled()
      expect(
        await database.getStatus({ statusId: parentStatusId })
      ).not.toBeNull()
    })

    it('refuses when Bluesky is not allowed by policy', async () => {
      const ownStatusId = await storeOwnPost()
      vi.mocked(isBlueskyAllowed).mockResolvedValue(false)

      await expect(
        deleteOwnBlueskyPost(database, actor, ownStatusId)
      ).rejects.toMatchObject({
        status: 422,
        message: BLUESKY_NOT_ALLOWED_MESSAGE
      })
      expect(post).not.toHaveBeenCalled()
    })
  })

  describe('replyToBlueskyPost idempotency', () => {
    it('stores once per key, replays the same status and rkey, and rejects a changed content hash', async () => {
      mockParent({ cid: APPVIEW_PARENT_CID })
      const idempotency = {
        key: 'service-reply-key-1',
        contentHash: 'hash-reply-1'
      }

      const first = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Idempotent reply',
        idempotency
      })
      expect(first.stored).toBe(true)
      const { statusId, write } = await readWrite(first)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(post).not.toHaveBeenCalled()

      await expect(
        database.getIdempotencyKey({ actorId: actor.id, key: idempotency.key })
      ).resolves.toMatchObject({
        statusId,
        contentHash: idempotency.contentHash,
        state: 'complete'
      })

      // A replay with the same key and content returns the stored reply.
      const second = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Idempotent reply',
        idempotency
      })
      expect(second).toEqual({ stored: true, statusId })
      expect(publish).toHaveBeenCalledTimes(1)
      expect(await database.getBlueskyReplyWrite({ statusId })).toMatchObject({
        uri: write.uri
      })

      // The same key and a different content hash is a conflict.
      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Different reply',
          idempotency: { key: idempotency.key, contentHash: 'hash-different' }
        })
      ).rejects.toBeInstanceOf(IdempotencyConflictError)
      expect(publish).toHaveBeenCalledTimes(1)
    })

    it('derives a different rkey for a different key', async () => {
      mockParent()
      const first = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Keyed reply',
        idempotency: { key: 'rkey-key-a', contentHash: 'hash-a' }
      })
      const { statusId } = await readWrite(first)
      mockParent()
      const other = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Keyed reply',
        idempotency: { key: 'rkey-key-b', contentHash: 'hash-b' }
      })
      const { statusId: otherStatusId } = await readWrite(other)
      expect(otherStatusId).not.toBe(statusId)
      expect(rkeyOf(otherStatusId)).not.toBe(rkeyOf(statusId))
    })

    it('answers a retry of a reply Bluesky refused with the stored error', async () => {
      mockParent()
      const idempotency = { key: 'refused-key', contentHash: 'hash-refused' }
      const first = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Refused by the PDS',
        idempotency
      })
      const { statusId } = await readWrite(first)
      // The job's refusal, as it records it.
      await testDb.db
        .updateTable('bluesky_reply_writes')
        .set({ state: 'failed', error: 'Bluesky refused this reply.' })
        .where('statusId', '=', statusId)
        .execute()
      await database.deleteStatus({
        statusId,
        actorId: blueskyActorId(OWN_DID)
      })

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Refused by the PDS',
          idempotency
        })
      ).rejects.toMatchObject({ message: 'Bluesky refused this reply.' })
      expect(publish).toHaveBeenCalledTimes(1)
    })

    it('answers a retry of a reply deleted before Bluesky had it as deleted, not as being posted', async () => {
      mockParent()
      const idempotency = { key: 'deleted-key', contentHash: 'hash-deleted' }
      const first = await replyToBlueskyPost(database, actor, {
        parentStatusId,
        text: 'Deleted while pending',
        idempotency
      })
      const { statusId } = await readWrite(first)
      post.mockResolvedValue({})
      await deleteOwnBlueskyPost(database, actor, statusId)

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Deleted while pending',
          idempotency
        })
      ).rejects.toBeInstanceOf(IdempotencyDeletedError)
      expect(await isDeletedBlueskyReply(database, statusId)).toBe(true)
      expect(publish).toHaveBeenCalledTimes(1)
    })

    it('answers { stored: false } for a key recorded for a Bluesky reply that was never stored', async () => {
      const statusId = blueskyPostId(OWN_DID, '3kneverstored')
      await database.createCompletedIdempotencyKey({
        actorId: actor.id,
        key: 'legacy-key',
        statusId,
        contentHash: 'hash-legacy'
      })

      await expect(
        replyToBlueskyPost(database, actor, {
          parentStatusId,
          text: 'Posted before replies were queued',
          idempotency: { key: 'legacy-key', contentHash: 'hash-legacy' }
        })
      ).resolves.toEqual({ stored: false })
      expect(publish).not.toHaveBeenCalled()
      expect(await isDeletedBlueskyReply(database, statusId)).toBe(false)
    })

    it('deduplicates concurrent requests with the same key into one stored reply and one job', async () => {
      mockParent()
      const idempotency = {
        key: 'service-concurrent-key',
        contentHash: 'hash-concurrent'
      }
      const input = { parentStatusId, text: 'Concurrent reply', idempotency }

      const [res1, res2] = await Promise.all([
        replyToBlueskyPost(database, actor, input),
        replyToBlueskyPost(database, actor, input)
      ])
      expect(res1.stored).toBe(true)
      expect(res2).toEqual(res1)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(post).not.toHaveBeenCalled()
    })
  })
})
