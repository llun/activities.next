import { NextRequest } from 'next/server'

import {
  GET as getStatusById,
  PUT as updateStatus
} from '@/app/api/v1/statuses/[id]/route'
import { IDEMPOTENCY_PENDING_STALE_MS } from '@/lib/database/domains/idempotency/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteServerSetting } from '@/lib/database/testing/fixtures'
import {
  getIdempotencyStatusId,
  seedIdempotencyKey
} from '@/lib/database/testing/idempotencyTestHelpers'
import type { Database } from '@/lib/database/types'
import { CounterKey } from '@/lib/database/utils/counter'
import {
  POST_BLUESKY_REPLY_JOB_NAME,
  SEND_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import { BlueskyLockTimeoutError } from '@/lib/services/bluesky/client'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import {
  BLUESKY_REPLY_BUSY_MESSAGE,
  BLUESKY_REPLY_LOCK_PREFIX,
  BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE,
  BLUESKY_REPLY_RATE_LIMIT_MESSAGE,
  BlueskyReplyRateLimitError,
  replyToBlueskyPost
} from '@/lib/services/bluesky/reply'
import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import { ROUTE_MAP_ATTACHMENT_NAME } from '@/lib/services/fitness-files/mapAttachments'
import { hashToken } from '@/lib/services/guards/OAuthGuard'
import {
  DIRECT_POST_WITHOUT_MENTION_ERROR,
  MAX_STORED_MEDIA_ATTACHMENTS,
  SCHEDULED_STATUSES_UNAVAILABLE_ERROR
} from '@/lib/services/mastodon/constants'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { getQueue } from '@/lib/services/queue'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'
import {
  CREATED_AT_INVALID_ERROR,
  CREATED_AT_WITH_SCHEDULED_AT_ERROR
} from '@/lib/services/statuses/backdatedCreatedAt'
import { storeBlueskyPost } from '@/lib/stub/blueskyPost'
import { seedDatabase } from '@/lib/stub/database'
import { statusPublicId } from '@/lib/stub/publicIds'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { createDeferred } from '@/lib/testing/deferred'
import {
  Status,
  StatusNote,
  StatusPoll,
  StatusType
} from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE } from '@/lib/utils/blueskyText'
import { getAttachmentMediaPath } from '@/lib/utils/getAttachmentMediaPath'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { getNoteFromStatus } from '@/lib/utils/getNoteFromStatus'
import { generatePublicId, getPublicIdTimestamp } from '@/lib/utils/publicId'
import { urlToId } from '@/lib/utils/urlToId'

import { GET, MAX_BATCH_STATUSES, POST } from './route'

// better-auth stores tokens hashed as SHA-256 base64url; the guard re-hashes the
// presented bearer token to look it up, so seeded tokens must match.

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

// The real serializer, wrapped so a test can make one call fail.
vi.mock('@/lib/services/mastodon/getMastodonStatus', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/services/mastodon/getMastodonStatus')
    >()
  return { ...actual, getMastodonStatus: vi.fn(actual.getMastodonStatus) }
})

// The remote fetch path, wrapped so only the unstored-remote tests drive it.
const { mockGetNote } = vi.hoisted(() => ({ mockGetNote: vi.fn() }))
vi.mock('@/lib/activities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/activities')>()
  return { ...actual, getNote: mockGetNote }
})

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/agent')>()),
  getBlueskyAgent: vi.fn().mockResolvedValue(null)
}))

vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  getPublicPosts: vi.fn().mockResolvedValue([]),
  getPublicProfiles: vi.fn().mockResolvedValue([])
}))

vi.mock('@/lib/services/bluesky/reply', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/bluesky/reply')>()
  return {
    ...actual,
    replyToBlueskyPost: vi.fn(actual.replyToBlueskyPost)
  }
})

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

describe('POST /api/v1/statuses', () => {
  const testDb = createTestDatabase()
  const { database, db, prepare } = testDb

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    // llun.dev is the one fixture domain that answers on the real internet:
    // it served HTTP 404 for the fixture actor's document. Serve the same 404
    // at the fetch boundary so the actor refresh path fails the same way
    // without a connection.
    fetchMock.resetMocks()
    fetchMock.doMock()
    fetchMock.mockResponse(async () => ({ status: 404, body: 'Not Found' }))
  })

  afterEach(() => {
    fetchMock.resetMocks()
    fetchMock.dontMock()
  })

  it('attaches JSON media_ids to the created status', async () => {
    const media = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/json-status-photo.webp',
        bytes: 2048,
        mimeType: 'image/jpeg',
        metaData: { width: 640, height: 480 },
        fileName: 'json-status-photo.jpg'
      },
      description: 'JSON media description'
    })

    expect(media).not.toBeNull()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Status created from JSON with media',
          media_ids: [media!.id]
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.media_attachments).toHaveLength(1)
    expect(mastodonStatus.media_attachments[0]).toMatchObject({
      type: 'image',
      url: 'https://llun.test/api/v1/files/medias/json-status-photo.webp',
      description: 'JSON media description',
      meta: {
        original: {
          width: 640,
          height: 480,
          size: '640x480'
        }
      }
    })

    const attachments = await database.getAttachmentsWithMedia({
      statusId: mastodonStatus.uri
    })
    expect(attachments).toHaveLength(1)
    expect(attachments[0]).toMatchObject({
      mediaId: String(media!.id),
      url: 'https://llun.test/api/v1/files/medias/json-status-photo.webp',
      name: 'JSON media description'
    })

    const status = (await database.getStatus({
      statusId: mastodonStatus.uri,
      withReplies: false
    })) as Status
    const activityPubNote = getNoteFromStatus(status)
    expect(activityPubNote?.attachment).toEqual([
      expect.objectContaining({
        type: 'Document',
        mediaType: 'image/jpeg',
        url: 'https://llun.test/api/v1/files/medias/json-status-photo.webp',
        name: 'JSON media description'
      })
    ])
    expect(getQueue().publish).toHaveBeenCalledTimes(1)
  })

  describe('unstored remote reply target', () => {
    const remoteActorId = EXTERNAL_ACTOR1

    const postReply = async (inReplyToId: string, status: string) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status, in_reply_to_id: inReplyToId }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

    const readStored = async (statusId: string) => {
      const stored = await database.getStatus({
        statusId,
        withReplies: false
      })
      expect(stored?.type).toBe(StatusType.enum.Note)
      return getNoteFromStatus(stored as Status)
    }

    it('stores the unstored remote public parent and creates the reply with its author mentioned', async () => {
      const remoteParentId = `${remoteActorId}/statuses/route-remote-reply-1`
      mockGetNote.mockResolvedValueOnce({
        id: remoteParentId,
        type: 'Note',
        attributedTo: remoteActorId,
        content: 'remote parent to reply to',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        published: '2026-04-26T10:00:00Z'
      })

      const response = await postReply(remoteParentId, 'a remote reply')

      expect(response.status).toBe(200)
      const mastodonStatus = await response.json()
      expect(mastodonStatus.in_reply_to_id).toBeTruthy()

      const storedParent = await database.getStatus({
        statusId: remoteParentId,
        withReplies: false
      })
      expect(storedParent?.type).toBe(StatusType.enum.Note)

      const storedReply = await database.getStatus({
        statusId: mastodonStatus.uri,
        withReplies: false
      })
      expect(storedReply?.type).toBe(StatusType.enum.Note)
      if (!storedReply || storedReply.type !== StatusType.enum.Note) {
        throw new Error('Expected note status')
      }
      expect(storedReply.reply).toBe(remoteParentId)
      // The parent's author is carried in the reply's mention addressing.
      const storedReplyNote = await readStored(mastodonStatus.uri)
      expect(storedReplyNote?.cc).toContain(remoteActorId)
    })

    it('a non-public remote note → 404, no reply created, nothing stored', async () => {
      const nonPublicId = `${remoteActorId}/statuses/route-remote-reply-private-1`
      mockGetNote.mockResolvedValueOnce({
        id: nonPublicId,
        type: 'Note',
        attributedTo: remoteActorId,
        content: 'followers only',
        to: [`${remoteActorId}/followers`],
        cc: [],
        published: '2026-04-26T10:00:00Z'
      })

      const response = await postReply(
        nonPublicId,
        'a reply to a followers-only post'
      )

      expect(response.status).toBe(404)
      expect(
        await database.getStatus({ statusId: nonPublicId, withReplies: false })
      ).toBeNull()
    })

    it('a local-domain id → 404, no fetch, nothing stored', async () => {
      const localStatusId =
        'https://llun.test/users/test2/statuses/route-local-missing-1'

      const response = await postReply(localStatusId, 'a reply to a local id')

      expect(response.status).toBe(404)
      expect(mockGetNote).not.toHaveBeenCalled()
      expect(
        await database.getStatus({
          statusId: localStatusId,
          withReplies: false
        })
      ).toBeNull()
    })

    it('rethrows FederationPolicyUnavailableError instead of answering 400 while other errors still answer 400', async () => {
      const remoteParentId = `${remoteActorId}/statuses/route-remote-reply-policy-unavailable`
      mockGetNote.mockRejectedValueOnce(new FederationPolicyUnavailableError())

      await expect(
        postReply(remoteParentId, 'a reply during policy outage')
      ).rejects.toThrow(FederationPolicyUnavailableError)

      const emojiSpy = vi
        .spyOn(database, 'getCustomEmojis')
        .mockRejectedValueOnce(new Error('Database hiccup'))
      try {
        const failed = await POST(
          new NextRequest('https://llun.test/api/v1/statuses', {
            method: 'POST',
            body: JSON.stringify({ status: 'Other failure :blobcat:' }),
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://llun.test'
            }
          }),
          { params: Promise.resolve({}) }
        )
        expect(failed.status).toBe(400)
      } finally {
        emojiSpy.mockRestore()
      }
    })
  })

  // The scheduled branch stores the reply target in the persisted params, and
  // the publish job resolves params.in_reply_to_id exactly at publish time —
  // so it must store the parent's client-facing publicId (getClientStatusId of
  // what getReadableStatusForAction returned), not the permalink alias the
  // client sent and not the raw ActivityPub id.
  it('stores the resolved parent id in the scheduled params when a scheduled reply names the parent by a permalink alias', async () => {
    const remoteActorId = EXTERNAL_ACTOR1
    const canonicalParentId =
      'https://llun.dev/users/test1/statuses/route-scheduled-alias-1'
    const requestedPermalink = 'https://llun.dev/@test1/route-scheduled-alias-1'
    mockGetNote.mockResolvedValueOnce({
      id: canonicalParentId,
      type: 'Note',
      attributedTo: remoteActorId,
      content: 'remote parent to reply to',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      published: '2026-04-26T10:00:00Z'
    })

    const response = await postStatus({
      status: 'a scheduled remote reply via an alias',
      in_reply_to_id: requestedPermalink,
      scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    })

    expect(response.status).toBe(200)
    const scheduled = await response.json()

    const stored = await database.getScheduledStatus({
      actorId: ACTOR1_ID,
      id: scheduled.id
    })
    const storedReplyToId = stored?.params.in_reply_to_id
    const parentPublicId = await statusPublicId(database, canonicalParentId)
    expect(storedReplyToId).toBe(parentPublicId)
    expect(scheduled.params.in_reply_to_id).toBe(parentPublicId)
    if (!storedReplyToId) {
      throw new Error('Expected stored params.in_reply_to_id')
    }
    expect(await resolveStatusIdParam(database, storedReplyToId)).toBe(
      canonicalParentId
    )
  })

  describe('a Bluesky post as the target', () => {
    const postWithKey = (body: Record<string, unknown>, idempKey: string) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempKey
          }
        }),
        { params: Promise.resolve({}) }
      )

    it.each([
      {
        description: 'a scheduled reply',
        key: 'replylater',
        body: (id: string) => ({
          status: 'a scheduled reply',
          in_reply_to_id: id,
          scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
        }),
        error: 'Replying to Bluesky posts is not supported yet.'
      },
      {
        description: 'a scheduled quote',
        key: 'quotelater',
        body: (id: string) => ({
          status: 'a scheduled quote',
          quoted_status_id: id,
          scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
        }),
        error: 'Quotes of Bluesky posts cannot be scheduled.'
      },
      {
        description: 'a backdated quote',
        key: 'quoteold',
        body: (id: string) => ({
          status: 'a backdated quote',
          quoted_status_id: id,
          created_at: '2025-01-01T00:00:00.000Z'
        }),
        error: 'Backdating Bluesky quotes is not supported.'
      },
      {
        description: 'a quote with a fitness file',
        key: 'quotefitness',
        body: (id: string) => ({
          status: 'a quote with a ride',
          quoted_status_id: id,
          fitness_file_id: 'fitness-file-123'
        }),
        error: 'Fitness files in Bluesky quotes are not supported.'
      },
      {
        description: 'a reply to a fediverse post that quotes it',
        key: 'quotefromap',
        body: (id: string) => ({
          status: 'a reply quoting Bluesky',
          in_reply_to_id: `${ACTOR1_ID}/statuses/post-1`,
          quoted_status_id: id
        }),
        error: 'A reply to a fediverse post cannot quote a Bluesky post.'
      },
      {
        description: 'a poll replying to a fediverse post that quotes it',
        key: 'quotepoll',
        body: (id: string) => ({
          status: 'a poll quoting Bluesky',
          in_reply_to_id: `${ACTOR1_ID}/statuses/post-1`,
          quoted_status_id: id,
          poll: { options: ['Yes', 'No'], expires_in: 3600 }
        }),
        error: 'A reply to a fediverse post cannot quote a Bluesky post.'
      }
    ])('refuses $description with 422', async ({ key, body, error }) => {
      const { statusId } = await storeBlueskyPost(database, key)
      const before = await database.getActorStatusesCount({
        actorId: ACTOR1_ID
      })

      const response = await postStatus(body(statusId))

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({ error })
      expect(await database.getActorStatusesCount({ actorId: ACTOR1_ID })).toBe(
        before
      )
    })

    it('stores a reply to a Bluesky post at once, returns it and queues its Bluesky write without ActivityPub delivery', async () => {
      const { statusId: parentId } = await storeBlueskyPost(database, 'replyok')
      const parentRecord = await database.getBlueskyRecordByStatusId({
        statusId: parentId
      })
      if (!parentRecord) throw new Error('Expected parent bluesky record')
      const { uri: parentUri, cid: parentCid } = parentRecord
      const ownDid = `did:plc:${'r'.repeat(24)}`
      await database.upsertBlueskyActor({
        did: ownDid,
        handle: 'routeuser.bsky.social'
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: ownDid,
        handle: 'routeuser.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const post = vi.fn()
      vi.mocked(getBlueskyAgent).mockResolvedValueOnce({
        did: ownDid,
        pdsUrl: 'https://pds.example.net/',
        get: vi.fn(),
        post
      } as unknown as BlueskyAgent)
      const parentDid = parentUri.slice('at://'.length).split('/')[0]
      vi.mocked(getPublicPosts).mockResolvedValueOnce([
        {
          uri: parentUri,
          cid: parentCid,
          author: { did: parentDid, handle: 'parent.bsky.social' },
          record: {
            $type: 'app.bsky.feed.post',
            text: 'Parent',
            createdAt: '2026-11-24T07:00:00.000Z'
          }
        }
      ])

      const response = await postStatus({
        status: 'Hello from route',
        in_reply_to_id: parentId,
        visibility: 'public'
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.uri.startsWith(blueskyPostId(ownDid, ''))).toBe(true)
      expect(data.content).toContain('Hello from route')
      expect(data.account.url).toBe(blueskyActorId(ownDid))
      // Not on Bluesky yet: the job writes it.
      expect(post).not.toHaveBeenCalled()
      const write = await database.getBlueskyReplyWrite({ statusId: data.uri })
      expect(write).toMatchObject({ state: 'pending', actorId: ACTOR1_ID })
      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      expect(getQueue().publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: POST_BLUESKY_REPLY_JOB_NAME,
          data: { statusId: data.uri }
        })
      )
      await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
    })

    it('maps Bluesky reply errors (not linked 422, lock busy 409, upstream 502)', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyerrs'
      )

      vi.mocked(getBlueskyAgent).mockResolvedValueOnce(null)
      const notLinked = await postStatus({
        status: 'Unlinked reply',
        in_reply_to_id: parentId
      })
      expect(notLinked.status).toBe(422)
      await expect(notLinked.json()).resolves.toEqual({
        error:
          'Link a Bluesky account in Settings › Other networks to reply to Bluesky posts.'
      })

      vi.mocked(replyToBlueskyPost).mockRejectedValueOnce(
        new BlueskyLockTimeoutError(`${BLUESKY_REPLY_LOCK_PREFIX}${ACTOR1_ID}`)
      )
      const busy = await postStatus({
        status: 'Concurrent reply',
        in_reply_to_id: parentId
      })
      expect(busy.status).toBe(409)
      await expect(busy.json()).resolves.toEqual({
        error: BLUESKY_REPLY_BUSY_MESSAGE
      })

      vi.mocked(replyToBlueskyPost).mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', 503)
      )
      const upstream = await postStatus({
        status: 'Upstream error',
        in_reply_to_id: parentId
      })
      expect(upstream.status).toBe(502)
      await expect(upstream.json()).resolves.toEqual({
        error: 'Bluesky did not accept the change. Please try again.'
      })

      vi.mocked(replyToBlueskyPost).mockRejectedValueOnce(
        new BlueskyReplyRateLimitError()
      )
      const limited = await postStatus({
        status: 'Too many replies',
        in_reply_to_id: parentId
      })
      expect(limited.status).toBe(429)
      await expect(limited.json()).resolves.toEqual({
        error: BLUESKY_REPLY_RATE_LIMIT_MESSAGE
      })
    })

    it('answers 503 when a legacy key names a reply not stored, or the saved reply cannot be read back', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replylag'
      )

      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
      const lagRes = await postStatus({
        status: 'Lagging reply',
        in_reply_to_id: parentId
      })
      expect(lagRes.status).toBe(503)
      await expect(lagRes.json()).resolves.toEqual({
        error: BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE
      })

      // Saved, but the stored reply could not be read back for the answer.
      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({
        stored: true,
        statusId: 'https://bsky.app/profile/did:plc:missing/post/3kmissing'
      })
      const loadFailRes = await postStatus({
        status: 'Load failed after post',
        in_reply_to_id: parentId
      })
      expect(loadFailRes.status).toBe(503)
      await expect(loadFailRes.json()).resolves.toEqual({
        error: BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE
      })
    })

    it('hands the author’s sensitive default to a reply that omits sensitive', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replysensitive'
      )
      await database.updateActor({ actorId: ACTOR1_ID, defaultSensitive: true })
      try {
        vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
        await postStatus({
          status: 'Sensitive by default on Bluesky',
          in_reply_to_id: parentId
        })
        expect(vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]).toEqual(
          expect.objectContaining({ sensitive: true })
        )

        vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
        await postStatus({
          status: 'Explicitly not sensitive on Bluesky',
          in_reply_to_id: parentId,
          sensitive: false
        })
        expect(vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]).toEqual(
          expect.objectContaining({ sensitive: false })
        )
      } finally {
        await database.updateActor({
          actorId: ACTOR1_ID,
          defaultSensitive: false
        })
      }
    })

    it('answers 422 with the reason when Bluesky refused the reply before the answer was read back', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyinline'
      )
      const statusId = 'https://bsky.app/profile/did:plc:refused/post/3krefused'
      // Under the inline NoQueue the write ran in the request and was refused, so the
      // stored reply is already gone and its write row says why.
      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({
        stored: true,
        statusId
      })
      const getWrite = vi
        .spyOn(database, 'getBlueskyReplyWrite')
        .mockResolvedValueOnce({
          statusId,
          state: 'failed',
          error: 'Bluesky did not accept the reply. Too long'
        } as Awaited<ReturnType<typeof database.getBlueskyReplyWrite>>)

      const res = await postStatus({
        status: 'Refused inline',
        in_reply_to_id: parentId
      })

      expect(getWrite).toHaveBeenCalledWith({ statusId })
      expect(res.status).toBe(422)
      await expect(res.json()).resolves.toEqual({
        error: 'Bluesky did not accept the reply. Too long'
      })
      getWrite.mockRestore()
    })

    it('posts a quote of a Bluesky post to Bluesky only, with or without a Bluesky parent', async () => {
      const { statusId: quotedId } = await storeBlueskyPost(database, 'quoteok')
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'quoteparent'
      )
      const before = await database.getActorStatusesCount({
        actorId: ACTOR1_ID
      })

      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
      await postStatus({ status: 'Quoting', quoted_status_id: quotedId })
      expect(vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]).toEqual(
        expect.objectContaining({ quotedStatusId: quotedId, text: 'Quoting' })
      )
      expect(
        vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]
      ).not.toHaveProperty('parentStatusId')

      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
      await postStatus({
        status: 'Replying and quoting',
        in_reply_to_id: parentId,
        quoted_status_id: quotedId
      })
      expect(vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]).toEqual(
        expect.objectContaining({
          parentStatusId: parentId,
          quotedStatusId: quotedId
        })
      )
      // Neither became a fediverse post.
      expect(await database.getActorStatusesCount({ actorId: ACTOR1_ID })).toBe(
        before
      )
    })

    it('answers 404 for a quoted Bluesky post that is not stored', async () => {
      vi.mocked(replyToBlueskyPost).mockClear()

      const response = await postStatus({
        status: 'Quoting nothing',
        quoted_status_id:
          'https://bsky.app/profile/did:plc:nobodyhere/post/3knothing'
      })

      expect(response.status).toBe(404)
      expect(replyToBlueskyPost).not.toHaveBeenCalled()
    })

    it('quotes the Bluesky post a boost id names', async () => {
      const { statusId: quotedId } = await storeBlueskyPost(
        database,
        'quoteboost'
      )
      const boostId = `${ACTOR1_ID}/statuses/boost-of-bluesky`
      await database.createAnnounce({
        id: boostId,
        actorId: ACTOR1_ID,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatusId: quotedId
      })
      vi.mocked(replyToBlueskyPost).mockClear()
      vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })

      await postStatus({ status: 'Quoting a boost', quoted_status_id: boostId })

      expect(vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2]).toEqual(
        expect.objectContaining({ quotedStatusId: quotedId })
      )
    })

    it("answers 404 for another account's Bluesky post still being posted, scheduled or not", async () => {
      const { actorId } = await storeBlueskyPost(database, 'quotehidden')
      const hidden = (await database.upsertBlueskyPost({
        uri: 'at://did:plc:quotehiddenzzzzzzzzzzzzz/app.bsky.feed.post/pending',
        cid: '',
        did: 'did:plc:quotehiddenzzzzzzzzzzzzz',
        rkey: 'pending',
        actorId,
        text: '<p>Not on Bluesky yet</p>',
        createdAt: Date.now(),
        attachments: [],
        addressedTo: [ACTOR2_ID]
      }))!
      vi.mocked(replyToBlueskyPost).mockClear()

      const response = await postStatus({
        status: 'Quoting a hidden post',
        quoted_status_id: hidden.statusId
      })

      expect(response.status).toBe(404)
      expect(replyToBlueskyPost).not.toHaveBeenCalled()

      const scheduled = await postStatus({
        status: 'Quoting a hidden post later',
        quoted_status_id: hidden.statusId,
        scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      })
      expect(scheduled.status).toBe(404)
    })

    it('refuses quoted_status_id of a fediverse post in a Bluesky reply with 422', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyquote'
      )
      vi.mocked(replyToBlueskyPost).mockClear()

      const response = await postStatus({
        status: 'Reply with quote',
        in_reply_to_id: parentId,
        quoted_status_id: `${ACTOR1_ID}/statuses/post-1`
      })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: 'A Bluesky reply can quote only a Bluesky post.'
      })
      expect(replyToBlueskyPost).not.toHaveBeenCalled()
    })

    it('refuses fitness_file_id in a Bluesky reply with 422', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyfitness'
      )
      vi.mocked(replyToBlueskyPost).mockClear()

      const response = await postStatus({
        status: 'Reply with fitness file',
        in_reply_to_id: parentId,
        fitness_file_id: 'fitness-file-123'
      })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: 'Fitness files in Bluesky replies are not supported.'
      })
      expect(replyToBlueskyPost).not.toHaveBeenCalled()
    })

    it('refuses backdated created_at in a Bluesky reply with 422', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replybackdate'
      )
      vi.mocked(replyToBlueskyPost).mockClear()

      const response = await postStatus({
        status: 'Backdated reply',
        in_reply_to_id: parentId,
        created_at: '2025-01-01T00:00:00.000Z'
      })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: 'Backdating Bluesky replies is not supported.'
      })
      expect(replyToBlueskyPost).not.toHaveBeenCalled()
    })

    it('replays a Bluesky reply with the same Idempotency-Key without storing or queueing it again', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyidemp'
      )
      const parentRecord = await database.getBlueskyRecordByStatusId({
        statusId: parentId
      })
      if (!parentRecord) throw new Error('Expected parent bluesky record')
      const { uri: parentUri, cid: parentCid } = parentRecord
      const ownDid = `did:plc:${'i'.repeat(24)}`
      const key = 'bsky-reply-idemp-stored'
      await database.upsertBlueskyActor({
        did: ownDid,
        handle: 'idempuser.bsky.social'
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: ownDid,
        handle: 'idempuser.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const post = vi.fn()
      vi.mocked(getBlueskyAgent).mockResolvedValue({
        did: ownDid,
        pdsUrl: 'https://pds.example.net/',
        get: vi.fn(),
        post
      } as unknown as BlueskyAgent)
      const parentDid = parentUri.slice('at://'.length).split('/')[0]
      vi.mocked(getPublicPosts).mockResolvedValueOnce([
        {
          uri: parentUri,
          cid: parentCid,
          author: { did: parentDid, handle: 'parent.bsky.social' },
          record: {
            $type: 'app.bsky.feed.post',
            text: 'Parent',
            createdAt: '2026-11-24T07:00:00.000Z'
          }
        }
      ])

      try {
        const body = {
          status: 'Idempotent Bluesky reply',
          in_reply_to_id: parentId,
          visibility: 'public'
        }
        const first = await postWithKey(body, key)
        expect(first.status).toBe(200)
        const firstData = await first.json()
        expect(getQueue().publish).toHaveBeenCalledTimes(1)

        // Retry with the same key returns the original status (200) without
        // storing or queueing it again.
        const replay = await postWithKey(body, key)
        expect(replay.status).toBe(200)
        const replayData = await replay.json()
        expect(replayData.uri).toBe(firstData.uri)
        expect(replayData.id).toBe(firstData.id)
        expect(getQueue().publish).toHaveBeenCalledTimes(1)

        // Retry with the same key and different content fails with 422.
        const conflict = await postWithKey(
          { ...body, status: 'Changed text' },
          key
        )
        expect(conflict.status).toBe(422)

        // Even if the Bluesky key were somehow in a non-complete state, replay
        // must never enqueue an ActivityPub send job.
        await db
          .updateTable('idempotency_keys')
          .set({ state: 'publish_failed' })
          .where('actorId', '=', ACTOR1_ID)
          .where('key', '=', key)
          .execute()
        const replayNonComplete = await postWithKey(body, key)
        expect(replayNonComplete.status).toBe(200)
        expect(getQueue().publish).toHaveBeenCalledTimes(1)
        expect(post).not.toHaveBeenCalled()

        // Once Bluesky refused it, a retry answers why instead of a 503.
        const attemptId = await database.beginBlueskyReplyWriteAttempt({
          statusId: firstData.uri
        })
        if (!attemptId) throw new Error('Expected to claim the reply write')
        await database.failBlueskyReplyWrite({
          statusId: firstData.uri,
          attemptId,
          error: 'Bluesky did not accept the reply. Blocked.'
        })
        const afterRefusal = await postWithKey(body, key)
        expect(afterRefusal.status).toBe(422)
        await expect(afterRefusal.json()).resolves.toEqual({
          error: 'Bluesky did not accept the reply. Blocked.'
        })
        expect(getQueue().publish).toHaveBeenCalledTimes(1)
      } finally {
        vi.mocked(getBlueskyAgent).mockResolvedValue(null)
        await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
      }
    })

    it('answers 503 posted-not-stored for a legacy key whose reply is not stored yet, then 200 once stored', async () => {
      const { statusId: parentId } = await storeBlueskyPost(
        database,
        'replyidemplag'
      )
      const ownDid = `did:plc:${'l'.repeat(24)}`
      const replyRkey = '3klagreply'
      const replyUri = `at://${ownDid}/app.bsky.feed.post/${replyRkey}`
      const replyCid = `bafyrei${'l'.repeat(52)}`
      const key = 'bsky-reply-idemp-lag'
      // Recorded before replies were stored first: Bluesky took the reply,
      // its copy here was never stored.
      // No content hash, as older keys may have.
      await db
        .insertInto('idempotency_keys')
        .values({
          actorId: ACTOR1_ID,
          key,
          statusId: blueskyPostId(ownDid, replyRkey),
          contentHash: null,
          state: 'complete',
          createdAt: new Date(),
          stateChangedAt: new Date()
        })
        .execute()

      const body = {
        status: 'Lagging idempotent reply',
        in_reply_to_id: parentId,
        visibility: 'public'
      }
      const retryBeforeSync = await postWithKey(body, key)
      expect(retryBeforeSync.status).toBe(503)
      await expect(retryBeforeSync.json()).resolves.toEqual({
        error: BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE
      })

      // Once sync stores the Bluesky reply locally, retrying with the same key returns 200.
      const ownActorId = await database.upsertBlueskyActor({
        did: ownDid,
        handle: 'laguser.bsky.social'
      })
      if (!ownActorId) throw new Error('Expected own Bluesky actor')
      await database.upsertBlueskyPost({
        uri: replyUri,
        cid: replyCid,
        did: ownDid,
        rkey: replyRkey,
        actorId: ownActorId,
        text: '<p>Lagging idempotent reply</p>',
        createdAt: Date.now(),
        replyToStatusId: parentId,
        attachments: []
      })

      const retryAfterSync = await postWithKey(body, key)
      expect(retryAfterSync.status).toBe(200)
      const syncedData = await retryAfterSync.json()
      expect(syncedData.uri).toBe(blueskyPostId(ownDid, replyRkey))
      expect(getQueue().publish).not.toHaveBeenCalled()
    })
  })

  describe('in_reply_to_id resolution', () => {
    // Regression coverage for the pre-existing bug: in_reply_to_id was never
    // decoded, so a colon-form (or publicId-form) reply target silently
    // created a non-reply because createNoteFromUserInput does an exact
    // `where('id', …)` lookup with no decoding of its own.
    it.each([
      {
        description: 'colon form',
        toParam: (parentId: string) => urlToId(parentId)
      },
      {
        description: 'publicId form',
        toParam: async (parentId: string) => {
          const parent = await database.getStatus({ statusId: parentId })
          if (!parent?.publicId) {
            throw new Error('seeded parent status is missing a publicId')
          }
          return parent.publicId
        }
      },
      {
        description: 'raw URI form',
        toParam: (parentId: string) => parentId
      }
    ])(
      'creates a reply when in_reply_to_id is given in $description',
      async ({ toParam }) => {
        const parent = await database.createNote({
          id: `${ACTOR1_ID}/statuses/route-reply-parent-${generatePublicId()}`,
          url: `${ACTOR1_ID}/statuses/route-reply-parent-${generatePublicId()}`,
          actorId: ACTOR1_ID,
          text: 'parent post',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: []
        })
        const inReplyToId = await toParam(parent.id)

        const response = await POST(
          new NextRequest('https://llun.test/api/v1/statuses', {
            method: 'POST',
            body: JSON.stringify({
              status: 'a reply',
              in_reply_to_id: inReplyToId
            }),
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://llun.test'
            }
          }),
          { params: Promise.resolve({}) }
        )

        expect(response.status).toBe(200)
        const mastodonStatus = await response.json()
        const created = await database.getStatus({
          statusId: mastodonStatus.uri,
          withReplies: false
        })
        expect(created?.type).toBe(StatusType.enum.Note)
        if (!created || created.type !== StatusType.enum.Note) {
          throw new Error('Expected note status')
        }
        expect(created.reply).toBe(parent.id)
      }
    )
  })

  it('creates a status via POST, emits its publicId, and reads back identically via the legacy colon-form id', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'a fresh status for the publicId round-trip'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const created = await response.json()

    const storedStatus = (await database.getStatus({
      statusId: created.uri,
      withReplies: false
    })) as Status
    if (!storedStatus.publicId) {
      throw new Error('newly created status is missing a publicId')
    }
    // PR 2 flips emission: the POST response id is the minted publicId, while
    // `uri` keeps carrying the ActivityPub URI.
    expect(created.id).toBe(storedStatus.publicId)

    const colonFormId = urlToId(created.uri)
    const [colonFormResponse, publicIdResponse] = await Promise.all([
      getStatusById(
        new NextRequest(`https://llun.test/api/v1/statuses/${colonFormId}`),
        { params: Promise.resolve({ id: colonFormId }) }
      ),
      getStatusById(
        new NextRequest(`https://llun.test/api/v1/statuses/${created.id}`),
        { params: Promise.resolve({ id: created.id }) }
      )
    ])

    expect(colonFormResponse.status).toBe(200)
    expect(publicIdResponse.status).toBe(200)
    expect(await publicIdResponse.json()).toEqual(
      await colonFormResponse.json()
    )
  })

  it('attaches form media_ids[] to the created status', async () => {
    const media = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/form-status-photo.webp',
        bytes: 4096,
        mimeType: 'image/png',
        metaData: { width: 300, height: 200 },
        fileName: 'form-status-photo.png'
      }
    })

    expect(media).not.toBeNull()

    const body = new URLSearchParams()
    body.set('status', 'Status created from form data')
    body.append('media_ids[]', media!.id)

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.media_attachments).toHaveLength(1)
    expect(mastodonStatus.media_attachments[0]).toMatchObject({
      type: 'image',
      url: 'https://llun.test/api/v1/files/medias/form-status-photo.webp',
      description: ''
    })

    const attachments = await database.getAttachmentsWithMedia({
      statusId: mastodonStatus.uri
    })
    expect(attachments).toHaveLength(1)
    expect(attachments[0]).toMatchObject({
      mediaId: String(media!.id),
      name: ''
    })
  })

  it('attaches multipart media_ids[] and ignores duplicates', async () => {
    const firstMedia = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/multipart-status-first.webp',
        bytes: 4096,
        mimeType: 'image/png',
        metaData: { width: 300, height: 200 },
        fileName: 'multipart-status-first.png'
      }
    })
    const secondMedia = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/multipart-status-second.webp',
        bytes: 4096,
        mimeType: 'image/png',
        metaData: { width: 400, height: 300 },
        fileName: 'multipart-status-second.png'
      }
    })

    expect(firstMedia).not.toBeNull()
    expect(secondMedia).not.toBeNull()

    const form = new FormData()
    form.set('status', 'Status created from multipart data')
    form.append('media_ids[]', firstMedia!.id)
    form.append('media_ids[]', firstMedia!.id)
    form.append('media_ids[]', secondMedia!.id)
    const request = new NextRequest('https://llun.test/api/v1/statuses', {
      method: 'POST',
      headers: {
        'Content-Type': 'multipart/form-data; boundary=test-boundary',
        Origin: 'https://llun.test'
      }
    })
    Object.defineProperty(request, 'formData', {
      value: vi.fn().mockResolvedValue(form)
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.media_attachments).toHaveLength(2)
    expect(mastodonStatus.media_attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: 'https://llun.test/api/v1/files/medias/multipart-status-first.webp'
        }),
        expect.objectContaining({
          url: 'https://llun.test/api/v1/files/medias/multipart-status-second.webp'
        })
      ])
    )

    const attachments = await database.getAttachmentsWithMedia({
      statusId: mastodonStatus.uri
    })
    expect(attachments).toHaveLength(2)
  })

  it('returns 422 when status has neither text nor media', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: '   '
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(422)
    expect(getQueue().publish).not.toHaveBeenCalled()
  })

  it('rejects media_ids that do not belong to the authenticated account', async () => {
    const media = await database.createMedia({
      actorId: ACTOR2_ID,
      original: {
        path: 'medias/other-account-photo.webp',
        bytes: 1024,
        mimeType: 'image/jpeg',
        metaData: { width: 100, height: 100 },
        fileName: 'other-account-photo.jpg'
      }
    })

    expect(media).not.toBeNull()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'This should not attach another account media',
          media_ids: [media!.id]
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(422)
  })

  it('rejects more media_ids than the stored ceiling advertises', async () => {
    const mediaIds = Array.from(
      { length: MAX_STORED_MEDIA_ATTACHMENTS + 1 },
      (_, index) => `too-many-attachments-${index}`
    )

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'This should not exceed the advertised attachment limit',
          media_ids: mediaIds
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(422)
    expect(getQueue().publish).not.toHaveBeenCalled()
  })

  it('accepts more media_ids than Mastodon renders and stores them all', async () => {
    // Mastodon shows only the first 4 of a post; this instance stores more.
    // That the outbound note carries them all is covered by the
    // getNoteFromStatus, createNote and sendUpdateNote tests.
    const storedCount = 5
    const mediaIds: string[] = []
    for (let index = 0; index < storedCount; index += 1) {
      const media = await database.createMedia({
        actorId: ACTOR1_ID,
        original: {
          path: `medias/many-attachments-${index}.webp`,
          bytes: 1024,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 },
          fileName: `many-attachments-${index}.jpg`
        }
      })
      expect(media).not.toBeNull()
      mediaIds.push(media!.id)
    }

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'A ride with more photos than Mastodon renders',
          media_ids: mediaIds
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data.media_attachments).toHaveLength(storedCount)
  })

  describe('stored-media ceiling with a fitness file', () => {
    const createOwnedMediaIds = async (prefix: string, count: number) => {
      const mediaIds: string[] = []
      for (let index = 0; index < count; index += 1) {
        const media = await database.createMedia({
          actorId: ACTOR1_ID,
          original: {
            path: `medias/${prefix}-${index}.webp`,
            bytes: 1024,
            mimeType: 'image/jpeg',
            metaData: { width: 100, height: 100 },
            fileName: `${prefix}-${index}.jpg`
          }
        })
        expect(media).not.toBeNull()
        mediaIds.push(media!.id)
      }
      return mediaIds
    }

    const createRideFitnessFile = async (name: string) => {
      const fitnessFile = await database.createFitnessFile({
        actorId: ACTOR1_ID,
        fileName: `${name}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 4096,
        path: `fitness/${name}.fit`
      })
      expect(fitnessFile).toBeDefined()
      return fitnessFile!.id
    }

    const postStatus = (body: Record<string, unknown>) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

    it.each([
      {
        description: 'refuses the full ceiling of photos',
        photoCount: MAX_STORED_MEDIA_ATTACHMENTS,
        expectedStatus: 422
      },
      {
        description: 'accepts one photo under the ceiling',
        photoCount: MAX_STORED_MEDIA_ATTACHMENTS - 1,
        expectedStatus: 200
      }
    ])(
      'counts the fitness file as one slot: $description',
      async ({ photoCount, expectedStatus }) => {
        const mediaIds = await createOwnedMediaIds(
          `fitness-slot-${photoCount}`,
          photoCount
        )
        const fitnessFileId = await createRideFitnessFile(
          `fitness-slot-${photoCount}`
        )

        const response = await postStatus({
          status: 'A ride with a full photo set',
          media_ids: mediaIds,
          fitness_file_id: fitnessFileId
        })

        expect(response.status).toBe(expectedStatus)
        if (expectedStatus === 422) {
          expect(getQueue().publish).not.toHaveBeenCalled()
          // The refused create leaves the fitness file free for a retry.
          const fitnessFile = await database.getFitnessFile({
            id: fitnessFileId
          })
          expect(fitnessFile?.statusId ?? null).toBeNull()
          return
        }
        const data = await response.json()
        expect(data.media_attachments).toHaveLength(photoCount)
      }
    )

    // POST a fitness post with `photoCount` photos; the job is queued, not run.
    const createFitnessPost = async (prefix: string, photoCount: number) => {
      const photoIds = await createOwnedMediaIds(`${prefix}-photo`, photoCount)
      const fitnessFileId = await createRideFitnessFile(prefix)
      const response = await postStatus({
        status: 'A ride to edit later',
        media_ids: photoIds,
        fitness_file_id: fitnessFileId
      })
      expect(response.status).toBe(200)
      const created = await response.json()
      const statusId = await resolveStatusIdParam(database, created.id)
      return {
        clientId: created.id as string,
        statusId,
        photoIds,
        fitnessFileId
      }
    }

    // What processFitnessFileJob does once the route is drawn: a media-manager
    // upload attached as the route map (isRouteMap, under
    // ROUTE_MAP_ATTACHMENT_NAME), its path recorded on the fitness file.
    const attachRouteMap = async ({
      prefix,
      statusId,
      fitnessFileId
    }: {
      prefix: string
      statusId: string
      fitnessFileId: string
    }) => {
      const url = `https://llun.test/api/v1/files/medias/${prefix}-route-map.webp`
      const mapMedia = await database.createMedia({
        actorId: ACTOR1_ID,
        original: {
          path: `medias/${prefix}-route-map.webp`,
          bytes: 2048,
          mimeType: 'image/webp',
          metaData: { width: 640, height: 480 },
          fileName: `${prefix}-route-map.png`
        }
      })
      expect(mapMedia).not.toBeNull()
      await database.createAttachment({
        actorId: ACTOR1_ID,
        statusId,
        mediaType: 'image/webp',
        url,
        width: 640,
        height: 480,
        name: ROUTE_MAP_ATTACHMENT_NAME,
        mediaId: mapMedia!.id,
        isRouteMap: true
      })
      await database.updateFitnessFileActivityData(fitnessFileId, {
        hasMapData: true,
        mapImagePath: getAttachmentMediaPath(url)
      })
      return mapMedia!.id
    }

    const editMedia = (clientId: string, body: Record<string, unknown>) =>
      updateStatus(
        new NextRequest(`https://llun.test/api/v1/statuses/${clientId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({ id: clientId }) }
      )

    const getStoredNote = async (statusId: string) => {
      const stored = await database.getStatus({ statusId, withReplies: false })
      if (!stored || stored.type !== StatusType.enum.Note) {
        throw new Error('Expected note status')
      }
      return stored
    }

    it('keeps the full photo set plus its route map editable', async () => {
      const prefix = 'fitness-edit'
      const { clientId, statusId, fitnessFileId } = await createFitnessPost(
        prefix,
        MAX_STORED_MEDIA_ATTACHMENTS - 1
      )
      const mapMediaId = await attachRouteMap({
        prefix,
        statusId,
        fitnessFileId
      })
      expect((await getStoredNote(statusId)).attachments).toHaveLength(
        MAX_STORED_MEDIA_ATTACHMENTS
      )

      // A correct client reads the status and sends every media id back with
      // its edit, the route map included. The second edit runs against what
      // the first one stored, so the map still counts as the map after an
      // edit has rewritten its row.
      for (const text of ['A ride, edited', 'A ride, edited again']) {
        const readResponse = await getStatusById(
          new NextRequest(`https://llun.test/api/v1/statuses/${clientId}`),
          { params: Promise.resolve({ id: clientId }) }
        )
        expect(readResponse.status).toBe(200)
        const everyMediaId = (await readResponse.json()).media_attachments.map(
          (attachment: { id: string }) => attachment.id
        )
        expect(everyMediaId).toHaveLength(MAX_STORED_MEDIA_ATTACHMENTS)

        const editResponse = await editMedia(clientId, {
          status: text,
          media_ids: everyMediaId
        })
        expect(editResponse.status).toBe(200)

        const edited = await getStoredNote(statusId)
        expect(edited.text).toBe(text)
        expect(edited.attachments).toHaveLength(MAX_STORED_MEDIA_ATTACHMENTS)
        expect(
          edited.attachments.filter(
            (attachment) => String(attachment.mediaId) === String(mapMediaId)
          )
        ).toHaveLength(1)
      }
    })

    // The photo editor's "Update posts" moves the map's attachment url to the
    // render and leaves the fitness file's mapImagePath on the uploaded
    // original, which the media's edits keep in their original slot. A revert
    // "Gallery only" then makes that original the media's live file again
    // while the post keeps showing the render.
    it.each([
      { description: 're-rendered', revert: false },
      {
        description: 're-rendered and then reverted for the gallery only',
        revert: true
      }
    ])(
      'keeps a route map $description in the photo editor editable',
      async ({ revert }) => {
        const prefix = `fitness-edit-rerendered-${revert ? 'reverted' : 'live'}`
        const { clientId, statusId, photoIds, fitnessFileId } =
          await createFitnessPost(prefix, MAX_STORED_MEDIA_ATTACHMENTS - 1)
        const mapMediaId = await attachRouteMap({
          prefix,
          statusId,
          fitnessFileId
        })
        const accountId = (await database.getActorFromId({ id: ACTOR1_ID }))!
          .account!.id
        const renderPath = `medias/${prefix}-route-map-render.webp`
        const edit = await database.applyMediaEdit({
          mediaId: mapMediaId,
          accountId,
          baseVersion: 0,
          // editSaveId is varchar(36) on PostgreSQL.
          saveId: `map-save-${revert ? 'reverted' : 'live'}`,
          recipe: '{"v":1}',
          render: {
            path: renderPath,
            bytes: 1024,
            mimeType: 'image/webp',
            width: 600,
            height: 450,
            blurhash: 'L00000fQfQfQfQfQfQfQfQfQfQfQ',
            focus: { x: 0, y: 0 }
          }
        })
        expect(edit.status).toBe('ok')
        await db
          .updateTable('attachments')
          .set({ url: `https://llun.test/api/v1/files/${renderPath}` })
          .where('statusId', '=', statusId)
          .where('mediaId', '=', Number(mapMediaId))
          .execute()
        if (revert) {
          const reverted = await database.revertMediaEdit({
            mediaId: mapMediaId,
            accountId,
            baseVersion: 1,
            saveId: 'map-revert'
          })
          expect(reverted.status).toBe('ok')
        }

        const response = await editMedia(clientId, {
          status: 'A ride with a cropped map',
          media_ids: [mapMediaId, ...photoIds]
        })

        expect(response.status).toBe(200)
        expect((await getStoredNote(statusId)).attachments).toHaveLength(
          MAX_STORED_MEDIA_ATTACHMENTS
        )
      }
    )

    // A second spelling ("012" beside "12") of a media new to the status
    // becomes an attachment row of its own, so it takes a slot like any id.
    it('counts every spelling of a media id against the route map slot', async () => {
      const prefix = 'fitness-edit-spellings'
      const { clientId, statusId } = await createFitnessPost(prefix, 1)
      const newPhotoIds = await createOwnedMediaIds(
        `${prefix}-new`,
        MAX_STORED_MEDIA_ATTACHMENTS - 1
      )
      const before = (await getStoredNote(statusId)).attachments.length

      const response = await editMedia(clientId, {
        media_ids: [...newPhotoIds, `0${newPhotoIds[0]}`]
      })

      expect(response.status).toBe(422)
      expect((await getStoredNote(statusId)).attachments).toHaveLength(before)
    })

    // A map attached later — the job running after the edit, a retry after a
    // failed render, a regeneration once a privacy zone is lifted — would take
    // a status filled to the ceiling one over it.
    it.each([
      {
        description: 'before the route map is attached',
        hasRouteMap: false
      },
      {
        description: 'in place of the attached route map',
        hasRouteMap: true
      }
    ])(
      'refuses an edit that fills the route map slot $description',
      async ({ hasRouteMap }) => {
        const prefix = `fitness-slot-edit-${hasRouteMap ? 'map' : 'nomap'}`
        const { clientId, statusId, photoIds, fitnessFileId } =
          await createFitnessPost(prefix, MAX_STORED_MEDIA_ATTACHMENTS - 1)
        if (hasRouteMap) {
          await attachRouteMap({ prefix, statusId, fitnessFileId })
        }
        const before = (await getStoredNote(statusId)).attachments.length
        const [extraPhotoId] = await createOwnedMediaIds(`${prefix}-extra`, 1)

        const response = await editMedia(clientId, {
          media_ids: [...photoIds, extraPhotoId]
        })

        expect(response.status).toBe(422)
        expect((await getStoredNote(statusId)).attachments).toHaveLength(before)
      }
    )
  })

  it('honors sensitive and language on a JSON create', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Marked sensitive without a content warning',
          sensitive: true,
          language: 'th'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    // Sensitive is honored even though there is no spoiler_text.
    expect(mastodonStatus.sensitive).toBe(true)
    expect(mastodonStatus.spoiler_text).toBe('')
    expect(mastodonStatus.language).toBe('th')
  })

  it('stores the declared language and sensitive flag and federates them as contentMap and sensitive', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Federated language and sensitive',
          sensitive: true,
          language: 'fr'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    const { uri } = await response.json()

    const status = (await database.getStatus({
      statusId: uri,
      withReplies: false
    })) as Status
    expect(status).toMatchObject({ language: 'fr', sensitive: true })
    const note = getNoteFromStatus(status)
    expect(note?.sensitive).toBe(true)
    expect(note?.contentMap).toEqual({ fr: note?.content })
  })

  describe('an omitted visibility', () => {
    const post = async (
      body: Record<string, unknown>,
      headers: Record<string, string> = {}
    ) => {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            ...headers
          }
        }),
        { params: Promise.resolve({}) }
      )
      return { status: response.status, body: await response.json() }
    }
    const setPostingPrivacy = (
      defaultPrivacy: 'public' | 'unlisted' | 'private' | 'direct'
    ) => database.updateActor({ actorId: ACTOR1_ID, defaultPrivacy })

    afterEach(async () => {
      await setPostingPrivacy('public')
    })

    it.each(['public', 'unlisted', 'private'] as const)(
      'takes the author’s posting privacy, %s, for a note and a poll',
      async (privacy) => {
        await setPostingPrivacy(privacy)

        const note = await post({ status: `Note, ${privacy} by default` })
        expect(note.body.visibility).toBe(privacy)
        const poll = await post({
          status: `Poll, ${privacy} by default`,
          poll: { options: ['a', 'b'], expires_in: 3600 }
        })
        expect(poll.body.visibility).toBe(privacy)
      }
    )

    it('lets an explicit visibility win over it', async () => {
      await setPostingPrivacy('private')
      const { body } = await post({ status: 'For all', visibility: 'public' })
      expect(body.visibility).toBe('public')
    })

    it.each([
      ['public', 'private', { to: [ACTIVITY_STREAM_PUBLIC], cc: [] }],
      ['private', 'public', { to: [`${ACTOR1_ID}/followers`], cc: [] }]
    ] as const)(
      'gives a reply the audience of its %s parent under a %s default',
      async (expected, privacy, recipients) => {
        const parentId = `${ACTOR1_ID}/statuses/omitted-visibility-${expected}`
        await database.createNote({
          id: parentId,
          url: parentId,
          actorId: ACTOR1_ID,
          text: 'A parent',
          to: [...recipients.to],
          cc: [...recipients.cc]
        })
        await setPostingPrivacy(privacy)

        const { body } = await post({
          status: 'A reply',
          in_reply_to_id: parentId
        })
        expect(body.visibility).toBe(expected)
      }
    )

    describe('on Bluesky, which has only public posts', () => {
      const lastVisibility = () =>
        vi.mocked(replyToBlueskyPost).mock.calls.at(-1)?.[2].visibility

      beforeEach(() => {
        vi.mocked(replyToBlueskyPost).mockClear()
      })

      it.each(['private', 'direct'] as const)(
        'refuses a quote under a %s default, as when it is asked for',
        async (privacy) => {
          const { statusId } = await storeBlueskyPost(
            database,
            `privacyquote${privacy}`
          )
          const quote = { status: 'A quote', quoted_status_id: statusId }
          const refusal = {
            status: 422,
            body: {
              error:
                'Quotes of Bluesky posts are public: Bluesky has no followers-only or direct posts.'
            }
          }
          await expect(
            post({ ...quote, visibility: privacy })
          ).resolves.toEqual(refusal)

          await setPostingPrivacy(privacy)
          await expect(post(quote)).resolves.toEqual(refusal)
        }
      )

      it('takes a quote under an unlisted default, as when it is asked for', async () => {
        const { statusId } = await storeBlueskyPost(
          database,
          'privacyquoteunlisted'
        )
        const quote = { status: 'A quote', quoted_status_id: statusId }
        vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
        const asked = await post({ ...quote, visibility: 'unlisted' })
        expect(lastVisibility()).toBe('unlisted')

        await setPostingPrivacy('unlisted')
        vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
        await expect(post(quote)).resolves.toEqual(asked)
        expect(lastVisibility()).toBe('unlisted')
      })

      it('takes an explicit public, and any reply, under a private default', async () => {
        const { statusId } = await storeBlueskyPost(database, 'privacyexplicit')
        await setPostingPrivacy('private')
        for (const [target, visibility] of [
          ['quoted_status_id', 'public'],
          ['in_reply_to_id', 'public'],
          ['in_reply_to_id', undefined]
        ] as const) {
          vi.mocked(replyToBlueskyPost).mockResolvedValueOnce({ stored: false })
          await post({ status: 'For all', [target]: statusId, visibility })
          expect(lastVisibility()).toBe(visibility)
        }
        expect(replyToBlueskyPost).toHaveBeenCalledTimes(3)
      })
    })

    it.each([
      ['an empty string', JSON.stringify({ status: 'Hi', visibility: '' })],
      ['null', JSON.stringify({ status: 'Hi', visibility: null })],
      [
        'an empty form field',
        new URLSearchParams({ status: 'Hi', visibility: '' })
      ]
    ])('is not %s: that is refused with 422', async (_, body) => {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body,
          headers: {
            Origin: 'https://llun.test',
            ...(typeof body === 'string'
              ? { 'Content-Type': 'application/json' }
              : {})
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(422)
    })

    it('says what a post lacks when it is direct by default and mentions nobody', async () => {
      await setPostingPrivacy('direct')

      await expect(post({ status: 'To whom?' })).resolves.toEqual({
        status: 422,
        body: { error: DIRECT_POST_WITHOUT_MENTION_ERROR }
      })
    })

    it('answers a repeated key with its post after the setting changed', async () => {
      await setPostingPrivacy('private')
      const headers = { 'Idempotency-Key': 'omitted-visibility' }
      const first = await post({ status: 'Only once' }, headers)
      await setPostingPrivacy('public')
      const again = await post({ status: 'Only once' }, headers)

      expect(again.body.id).toBe(first.body.id)
      expect(again.body.visibility).toBe('private')
    })
  })

  describe('an omitted sensitive', () => {
    const post = (body: Record<string, unknown>) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

    afterEach(async () => {
      await database.updateActor({
        actorId: ACTOR1_ID,
        defaultSensitive: false
      })
    })

    it('takes the author’s "Mark media as sensitive by default"', async () => {
      await database.updateActor({ actorId: ACTOR1_ID, defaultSensitive: true })

      const response = await post({ status: 'Sensitive by default' })
      expect(response.status).toBe(200)
      expect((await response.json()).sensitive).toBe(true)

      const poll = await post({
        status: 'Sensitive poll by default',
        poll: { options: ['a', 'b'], expires_in: 3600 }
      })
      expect(poll.status).toBe(200)
      expect((await poll.json()).sensitive).toBe(true)
    })

    it('is not sensitive when the setting is off, and an explicit false wins over it', async () => {
      const off = await post({ status: 'Not sensitive by default' })
      expect((await off.json()).sensitive).toBe(false)

      await database.updateActor({ actorId: ACTOR1_ID, defaultSensitive: true })
      const explicit = await post({
        status: 'Explicitly not sensitive',
        sensitive: false
      })
      expect((await explicit.json()).sensitive).toBe(false)
    })
  })

  it('coerces a form-encoded sensitive=false into a non-sensitive status', async () => {
    const body = new URLSearchParams()
    body.set('status', 'Form sensitive false should not be sensitive')
    body.set('sensitive', 'false')

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.sensitive).toBe(false)
  })

  it('creates a poll from JSON poll params', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Favourite color?',
          poll: {
            options: ['Red', 'Green', 'Blue'],
            expires_in: 3600,
            multiple: true
          }
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.poll).not.toBeNull()
    expect(mastodonStatus.poll.multiple).toBe(true)
    expect(mastodonStatus.poll.options).toEqual([
      { title: 'Red', votes_count: 0 },
      { title: 'Green', votes_count: 0 },
      { title: 'Blue', votes_count: 0 }
    ])
  })

  it('rejects a status over the configured character limit with 422', async () => {
    await database.setServerSettings([
      { key: 'posts.maxCharacters', value: 10 }
    ])
    invalidateServerSettingsCache(database)
    try {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'x'.repeat(11) }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(422)
    } finally {
      await deleteServerSetting(db, { key: 'posts.maxCharacters' })
      invalidateServerSettingsCache(database)
    }
  })

  it('accepts a longer status when the character limit is raised', async () => {
    await database.setServerSettings([
      {
        key: 'posts.maxCharacters',
        value: 5000
      }
    ])
    invalidateServerSettingsCache(database)
    try {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'x'.repeat(1000) }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(200)
    } finally {
      await deleteServerSetting(db, { key: 'posts.maxCharacters' })
      invalidateServerSettingsCache(database)
    }
  })

  it('rejects a poll with more options than the configured limit with 422', async () => {
    await database.setServerSettings([{ key: 'polls.maxOptions', value: 2 }])
    invalidateServerSettingsCache(database)
    try {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({
            status: 'Pick one',
            poll: { options: ['a', 'b', 'c'], expires_in: 3600 }
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(422)
    } finally {
      await deleteServerSetting(db, { key: 'polls.maxOptions' })
      invalidateServerSettingsCache(database)
    }
  })

  it('creates a poll from flattened form poll params', async () => {
    const body = new URLSearchParams()
    body.set('status', 'Tea or coffee?')
    body.append('poll[options][]', 'Tea')
    body.append('poll[options][]', 'Coffee')
    body.set('poll[expires_in]', '600')

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.poll.options).toEqual([
      { title: 'Tea', votes_count: 0 },
      { title: 'Coffee', votes_count: 0 }
    ])
    expect(mastodonStatus.poll.multiple).toBe(false)
  })

  it('persists poll hide_totals on a JSON poll create', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Secret tally?',
          poll: { options: ['Yes', 'No'], expires_in: 3600, hide_totals: true }
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    const status = (await database.getStatus({
      statusId: mastodonStatus.uri,
      withReplies: false
    })) as StatusPoll
    expect(status.hideTotals).toBe(true)
  })

  it('rejects a status that carries both media and a poll with 422', async () => {
    const media = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/poll-and-media.webp',
        bytes: 1024,
        mimeType: 'image/jpeg',
        metaData: { width: 100, height: 100 },
        fileName: 'poll-and-media.jpg'
      }
    })
    expect(media).not.toBeNull()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Cannot have both',
          media_ids: [media!.id],
          poll: { options: ['a', 'b'], expires_in: 3600 }
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(422)
  })

  it('rejects a poll with fewer than two options with 422', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Only one option',
          poll: { options: ['Lonely'], expires_in: 3600 }
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(422)
  })

  it('returns the original status for a repeated Idempotency-Key', async () => {
    const idempotencyKey = 'idem-key-abc-123'
    const makeRequest = () =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'Idempotent create' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempotencyKey
          }
        }),
        { params: Promise.resolve({}) }
      )

    const firstResponse = await makeRequest()
    expect(firstResponse.status).toBe(200)
    const firstStatus = await firstResponse.json()

    const secondResponse = await makeRequest()
    expect(secondResponse.status).toBe(200)
    const secondStatus = await secondResponse.json()

    // Same status id is returned, and no duplicate was created.
    expect(secondStatus.id).toBe(firstStatus.id)
    const owned = await database.getActorStatuses({ actorId: ACTOR1_ID })
    const matching = owned.filter((status) => status.id === firstStatus.uri)
    expect(matching).toHaveLength(1)
  })

  it('does not resurrect a deleted status for a reused Idempotency-Key and responds with 410', async () => {
    const idempotencyKey = 'idem-key-orphan-456'
    const makeRequest = () =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'Idempotent then deleted' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempotencyKey
          }
        }),
        { params: Promise.resolve({}) }
      )

    const firstResponse = await makeRequest()
    expect(firstResponse.status).toBe(200)
    const firstStatus = await firstResponse.json()

    // Deleting the status keeps its idempotency key so stale retries cannot
    // resurrect the deleted post.
    await database.deleteStatus({ statusId: firstStatus.uri })
    await expect(
      getIdempotencyStatusId(db, {
        actorId: ACTOR1_ID,
        key: idempotencyKey
      })
    ).resolves.toBe(firstStatus.uri)

    const secondResponse = await makeRequest()
    expect(secondResponse.status).toBe(410)
    await expect(secondResponse.json()).resolves.toEqual({
      error: expect.stringContaining('deleted')
    })
    await expect(
      database.getStatus({ statusId: firstStatus.uri })
    ).resolves.toBeNull()
  })

  it('rejects a reused Idempotency-Key with different request content with 422', async () => {
    const idempotencyKey = 'idem-key-conflict-789'
    const firstResponse = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Original body',
          visibility: 'public'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test',
          'Idempotency-Key': idempotencyKey
        }
      }),
      { params: Promise.resolve({}) }
    )
    expect(firstResponse.status).toBe(200)

    const conflictResponse = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Different body',
          visibility: 'public'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test',
          'Idempotency-Key': idempotencyKey
        }
      }),
      { params: Promise.resolve({}) }
    )
    expect(conflictResponse.status).toBe(422)
    await expect(conflictResponse.json()).resolves.toEqual({
      error: expect.stringContaining('Idempotency-Key')
    })
  })

  it('counts the Bluesky cross-post choice in the Idempotency-Key content', async () => {
    const post = (body: Record<string, unknown>) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': 'idem-key-bluesky-crosspost'
          }
        }),
        { params: Promise.resolve({}) }
      )
    const first = await post({ status: 'Cross-post choice' })
    expect(first.status).toBe(200)
    const changed = await post({
      status: 'Cross-post choice',
      bluesky_crosspost: false
    })
    expect(changed.status).toBe(422)
  })

  it('keeps the Idempotency-Key hash of a body without the Bluesky field, and replays it', async () => {
    const idempotencyKey = 'idem-key-bluesky-absent'
    const makeRequest = () =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'No Bluesky choice' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempotencyKey
          }
        }),
        { params: Promise.resolve({}) }
      )

    const first = await makeRequest()
    expect(first.status).toBe(200)
    const firstStatus = await first.json()

    // The hash the route computed before the Bluesky option existed: the same
    // body, with no bluesky_crosspost key at all. An in-flight key from before
    // the upgrade therefore still matches its retry.
    const row = await db
      .selectFrom('idempotency_keys')
      .select('contentHash')
      .where('actorId', '=', ACTOR1_ID)
      .where('key', '=', idempotencyKey)
      .executeTakeFirstOrThrow()
    expect(row.contentHash).toBe(
      getHashFromString(
        JSON.stringify({
          status: 'No Bluesky choice',
          in_reply_to_id: null,
          quoted_status_id: null,
          quote_approval_policy: null,
          spoiler_text: null,
          media_ids: [],
          fitness_file_id: null,
          visibility: null,
          language: null,
          sensitive: false,
          scheduled_at: null,
          created_at: null,
          poll: null
        })
      )
    )

    // A replay of the same key and body is answered with the kept status.
    const replay = await makeRequest()
    expect(replay.status).toBe(200)
    expect((await replay.json()).id).toBe(firstStatus.id)
  })

  it('passes the Bluesky cross-post choice to the new post', async () => {
    await database.saveBlueskyAccount({
      actorId: ACTOR1_ID,
      did: `did:plc:${'x'.repeat(24)}`,
      handle: 'crosspost.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    const post = async (body: Record<string, unknown>) => {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(200)
      const { uri } = await response.json()
      return database.getBlueskyCrosspost({ statusId: uri })
    }

    try {
      await expect(
        post({ status: 'Stays here', bluesky_crosspost: false })
      ).resolves.toBeNull()
      await expect(
        post({
          status: 'Poll stays here',
          poll: { options: ['A', 'B'], expires_in: 3600 },
          bluesky_crosspost: false
        })
      ).resolves.toBeNull()
      await expect(
        post({ status: 'Goes to Bluesky', bluesky_crosspost: 'true' })
      ).resolves.toMatchObject({ state: 'pending' })
    } finally {
      await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
    }
  })

  it("answers the owner's cross-post state on the created status", async () => {
    await database.saveBlueskyAccount({
      actorId: ACTOR1_ID,
      did: `did:plc:${'y'.repeat(24)}`,
      handle: 'created.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    try {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({
            status: 'Cross-posted on create',
            bluesky_crosspost: true
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      // The create claimed the cross-post before answering, so the owner sees
      // its state instead of null.
      await expect(response.json()).resolves.toMatchObject({
        bluesky_crosspost: { state: 'pending', url: null, error: null }
      })
    } finally {
      await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
    }
  })

  it('enqueues and returns the Bluesky cross-post when an idempotent POST recovers a failed publish', async () => {
    await database.saveBlueskyAccount({
      actorId: ACTOR1_ID,
      did: `did:plc:${'z'.repeat(24)}`,
      handle: 'recover.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    const idempotencyKey = 'idem-key-bluesky-recover'
    const makeRequest = (bluesky_crosspost: boolean, key = idempotencyKey) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({
            status: 'Recovered via route',
            bluesky_crosspost
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': key
          }
        }),
        { params: Promise.resolve({}) }
      )

    try {
      // Queue is unavailable throughout the first request, then recovers for
      // the retry.
      vi.mocked(getQueue().publish).mockRejectedValue(new Error('Queue down'))
      const first = await makeRequest(true)
      expect(first.status).toBe(503)

      vi.mocked(getQueue().publish).mockResolvedValue(undefined)
      const retry = await makeRequest(true)
      expect(retry.status).toBe(200)
      const data = await retry.json()
      expect(data).toMatchObject({
        bluesky_crosspost: { state: 'pending', url: null, error: null }
      })
      expect(
        await database.getBlueskyCrosspost({ statusId: data.uri })
      ).toMatchObject({ state: 'pending' })

      // Opt-out request recovered via the route must not claim a cross-post.
      vi.mocked(getQueue().publish).mockRejectedValue(new Error('Queue down'))
      const firstOff = await makeRequest(false, 'idem-key-bluesky-recover-off')
      expect(firstOff.status).toBe(503)

      vi.mocked(getQueue().publish).mockResolvedValue(undefined)
      const retryOff = await makeRequest(false, 'idem-key-bluesky-recover-off')
      expect(retryOff.status).toBe(200)
      const dataOff = await retryOff.json()
      expect(dataOff.bluesky_crosspost).toBeNull()
      expect(
        await database.getBlueskyCrosspost({ statusId: dataOff.uri })
      ).toBeNull()
    } finally {
      vi.mocked(getQueue().publish).mockResolvedValue(undefined)
      await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
    }
  })

  it("answers the owner's cross-post state on an edited status", async () => {
    const status = await database.createNote({
      id: `${ACTOR1_ID}/statuses/crosspost-edit-response`,
      url: `${ACTOR1_ID}/statuses/crosspost-edit-response`,
      actorId: ACTOR1_ID,
      text: 'Before edit',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    await database.claimBlueskyCrosspost({
      statusId: status.id,
      actorId: ACTOR1_ID
    })

    const clientId = urlToId(status.id)
    const response = await updateStatus(
      new NextRequest(`https://llun.test/api/v1/statuses/${clientId}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'After edit' }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({ id: clientId }) }
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      bluesky_crosspost: { state: 'pending', url: null, error: null }
    })
  })

  it('replays a kept Idempotency-Key before the content limits, so a retry after the limit was lowered gets the kept status', async () => {
    const idempotencyKey = 'idem-key-limit-lowered'
    const makeRequest = (status: string) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempotencyKey
          }
        }),
        { params: Promise.resolve({}) }
      )
    const kept = 'x'.repeat(20)
    const firstResponse = await makeRequest(kept)
    expect(firstResponse.status).toBe(200)
    const firstStatus = await firstResponse.json()

    await database.setServerSettings([
      { key: 'posts.maxCharacters', value: 10 }
    ])
    invalidateServerSettingsCache(database)
    try {
      const retry = await makeRequest(kept)
      expect(retry.status).toBe(200)
      await expect(retry.json()).resolves.toMatchObject({ id: firstStatus.id })

      // A different payload under the same key is still the key conflict,
      // not the limit error.
      const mismatched = await makeRequest('y'.repeat(20))
      expect(mismatched.status).toBe(422)
      await expect(mismatched.json()).resolves.toEqual({
        error: expect.stringContaining('Idempotency-Key')
      })
    } finally {
      await deleteServerSetting(db, { key: 'posts.maxCharacters' })
      invalidateServerSettingsCache(database)
    }
    const owned = await database.getActorStatuses({ actorId: ACTOR1_ID })
    expect(
      owned.filter((status) => status.id === firstStatus.uri)
    ).toHaveLength(1)
  })

  it('creates and federates only one status under concurrent duplicate Idempotency-Key requests', async () => {
    const idempotencyKey = 'idem-key-concurrent-race'
    const publishMock = vi.mocked(getQueue().publish)
    publishMock.mockClear()

    const makeConcurrentRequest = () =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'Concurrent idempotent post' }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test',
            'Idempotency-Key': idempotencyKey
          }
        }),
        { params: Promise.resolve({}) }
      )

    const responses = await Promise.all([
      makeConcurrentRequest(),
      makeConcurrentRequest(),
      makeConcurrentRequest()
    ])

    for (const response of responses) {
      expect(response.status).toBe(200)
    }
    const payloads = await Promise.all(responses.map((r) => r.json()))
    expect(payloads[1].id).toBe(payloads[0].id)
    expect(payloads[2].id).toBe(payloads[0].id)
    expect(payloads[1].uri).toBe(payloads[0].uri)
    expect(payloads[2].uri).toBe(payloads[0].uri)

    const owned = await database.getActorStatuses({ actorId: ACTOR1_ID })
    const matching = owned.filter(
      (status) =>
        status.type === StatusType.enum.Note &&
        status.text === 'Concurrent idempotent post'
    )
    expect(matching).toHaveLength(1)
    const sendNotePublishes = publishMock.mock.calls.filter(
      ([message]) => message.name === SEND_NOTE_JOB_NAME
    )
    expect(sendNotePublishes).toHaveLength(1)
  })

  const postStatus = (body: Record<string, unknown>, idempotencyKey?: string) =>
    POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {})
        }
      }),
      { params: Promise.resolve({}) }
    )

  const statusesWithText = async (text: string) =>
    (await database.getActorStatuses({ actorId: ACTOR1_ID })).filter(
      (status) =>
        status.type !== StatusType.enum.Announce && status.text.includes(text)
    )

  it('rejects an Idempotency-Key longer than 255 characters with 422 before creating anything', async () => {
    const response = await postStatus(
      { status: 'Status with an over-long key' },
      'k'.repeat(256)
    )

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      error: expect.stringContaining('Idempotency-Key')
    })
    await expect(
      statusesWithText('Status with an over-long key')
    ).resolves.toHaveLength(0)
  })

  it('accepts an Idempotency-Key of exactly 255 characters', async () => {
    const response = await postStatus(
      { status: 'Status with a 255-character key' },
      'k'.repeat(255)
    )
    expect(response.status).toBe(200)
  })

  const createTestMedia = (name: string) =>
    database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: `medias/${name}.webp`,
        bytes: 1024,
        mimeType: 'image/jpeg',
        metaData: { width: 10, height: 10 },
        fileName: `${name}.jpg`
      }
    })

  const rowsForStatus = (
    table: 'tags' | 'attachments' | 'timelines',
    statusId: string
  ) =>
    db
      .selectFrom(table)
      .select('statusId')
      .where('statusId', '=', statusId)
      .execute()

  const keyState = async (key: string) =>
    (await database.getIdempotencyKey({ actorId: ACTOR1_ID, key }))?.state

  it('keeps the post and responds 503 when the federation publish fails, and a retry with the key sends it', async () => {
    const idempotencyKey = 'idem-key-publish-fails'
    const text = 'Saved then sent #resent'
    const media = await createTestMedia('kept-photo')
    const publishMock = vi.mocked(getQueue().publish)
    publishMock.mockRejectedValueOnce(new Error('Queue unavailable'))

    const failed = await postStatus(
      { status: text, media_ids: [media!.id] },
      idempotencyKey
    )

    expect(failed.status).toBe(503)
    await expect(failed.json()).resolves.toEqual({
      error: expect.stringContaining('Idempotency-Key')
    })
    const firstJob = publishMock.mock.calls[0][0]
    const statusId = String((firstJob.data as { statusId: string }).statusId)
    expect(firstJob).toMatchObject({
      id: getHashFromString(statusId),
      name: SEND_NOTE_JOB_NAME
    })
    await expect(statusesWithText(text)).resolves.toHaveLength(1)
    await expect(keyState(idempotencyKey)).resolves.toBe('publish_failed')
    await expect(rowsForStatus('attachments', statusId)).resolves.toHaveLength(
      1
    )

    publishMock.mockClear()
    const retried = await postStatus(
      { status: text, media_ids: [media!.id] },
      idempotencyKey
    )

    expect(retried.status).toBe(200)
    const sent = await retried.json()
    expect(sent.uri).toBe(statusId)
    expect(sent.media_attachments).toHaveLength(1)
    expect(publishMock).toHaveBeenCalledTimes(1)
    expect(publishMock.mock.calls[0][0]).toEqual(firstJob)
    await expect(keyState(idempotencyKey)).resolves.toBe('complete')
    await expect(statusesWithText(text)).resolves.toHaveLength(1)
  })

  it('keeps a keyless post and responds 503 when the federation publish fails', async () => {
    const text = 'Keyless saved then queue fails'
    vi.mocked(getQueue().publish).mockRejectedValueOnce(
      new Error('Queue unavailable')
    )

    const response = await postStatus({ status: text })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: 'Your post was saved but could not be sent'
    })
    await expect(statusesWithText(text)).resolves.toHaveLength(1)
  })

  // A 400 tells the client nothing was kept, so an edit would post the saved
  // post again under a new key. Every failure after the save answers 503.
  it.each([
    {
      description: 'serializing it throws',
      fail: () =>
        vi
          .mocked(getMastodonStatus)
          .mockRejectedValueOnce(new Error('serialize failed'))
    },
    {
      description: 'it cannot be loaded for the response',
      fail: () => vi.mocked(getMastodonStatus).mockResolvedValueOnce(null)
    }
  ])(
    'responds 503, not 400, when a saved post fails because $description, and a retry with the key returns it',
    async ({ description, fail }) => {
      const idempotencyKey = `idem-key-saved-${description}`
      const text = `Saved, then ${description}`
      fail()
      const failed = await postStatus({ status: text }, idempotencyKey)
      expect(failed.status).toBe(503)
      await expect(failed.json()).resolves.toMatchObject({
        error: expect.stringContaining('Idempotency-Key')
      })
      await expect(statusesWithText(text)).resolves.toHaveLength(1)

      const retried = await postStatus({ status: text }, idempotencyKey)
      expect(retried.status).toBe(200)
      await expect(statusesWithText(text)).resolves.toHaveLength(1)
    }
  )

  it.each([
    {
      description: 'serializing it throws',
      fail: () =>
        vi
          .mocked(getMastodonStatus)
          .mockRejectedValueOnce(new Error('serialize failed'))
    },
    {
      description: 'it cannot be loaded for the response',
      fail: () => vi.mocked(getMastodonStatus).mockResolvedValueOnce(null)
    }
  ])(
    'responds 503 when the replay of a kept key fails because $description',
    async ({ description, fail }) => {
      const idempotencyKey = `idem-key-replay-${description}`
      const text = `Replayed post, then ${description}`
      expect((await postStatus({ status: text }, idempotencyKey)).status).toBe(
        200
      )
      fail()
      expect((await postStatus({ status: text }, idempotencyKey)).status).toBe(
        503
      )
      await expect(statusesWithText(text)).resolves.toHaveLength(1)
    }
  )

  it('responds 503 when a failed create cannot be discarded, because the post stays', async () => {
    const idempotencyKey = 'idem-key-discard-fails'
    const text = 'Kept after a failed discard'
    const media = await createTestMedia('kept-after-discard-photo')
    const attachmentSpy = vi
      .spyOn(database, 'createAttachment')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    const discardSpy = vi
      .spyOn(database, 'discardUnpublishedStatus')
      .mockRejectedValueOnce(new Error('Database gone'))
    try {
      const failed = await postStatus(
        { status: text, media_ids: [media!.id] },
        idempotencyKey
      )
      expect(failed.status).toBe(503)
    } finally {
      attachmentSpy.mockRestore()
      discardSpy.mockRestore()
    }
    await expect(statusesWithText(text)).resolves.toHaveLength(1)
    await expect(
      database.getIdempotencyKey({ actorId: ACTOR1_ID, key: idempotencyKey })
    ).resolves.toMatchObject({ state: 'pending' })
  })

  it('rejects a fitness file that another status already holds with 422 and creates nothing', async () => {
    const fitnessFile = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      fileName: 'taken.fit',
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 4096,
      path: 'fitness/taken.fit'
    })
    const first = await postStatus({
      status: 'Holds the file',
      fitness_file_id: fitnessFile!.id
    })
    expect(first.status).toBe(200)

    const second = await postStatus({
      status: 'Wants the same file',
      fitness_file_id: fitnessFile!.id
    })

    expect(second.status).toBe(422)
    await expect(statusesWithText('Wants the same file')).resolves.toHaveLength(
      0
    )
  })

  it("reports the replaying actor's favourite on a repeated Idempotency-Key", async () => {
    const idempotencyKey = 'idem-key-viewer-state'
    const created = await (
      await postStatus({ status: 'Favourite me' }, idempotencyKey)
    ).json()
    expect(created.favourited).toBe(false)
    await database.createLike({ actorId: ACTOR1_ID, statusId: created.uri })

    const replayed = await postStatus(
      { status: 'Favourite me' },
      idempotencyKey
    )

    expect(replayed.status).toBe(200)
    await expect(replayed.json()).resolves.toMatchObject({
      id: created.id,
      favourited: true,
      quote_approval: created.quote_approval
    })
  })

  // Ages a key past IDEMPOTENCY_PENDING_STALE_MS, as if its request stopped.
  const ageKey = (key: string) => {
    const past = new Date(Date.now() - IDEMPOTENCY_PENDING_STALE_MS)
    return db
      .updateTable('idempotency_keys')
      .set({ createdAt: past, stateChangedAt: past })
      .where('actorId', '=', ACTOR1_ID)
      .where('key', '=', key)
      .execute()
  }

  it('responds 503 and leaves the key pending when the publish claim throws, so a retry sends the post once it is stale', async () => {
    const idempotencyKey = 'idem-key-claim-throws'
    const text = 'Claim failed then sent'
    const publishMock = vi.mocked(getQueue().publish)
    const claimSpy = vi
      .spyOn(database, 'claimIdempotencyKeyPublish')
      .mockRejectedValueOnce(new Error('Database unavailable'))
    try {
      const failed = await postStatus({ status: text }, idempotencyKey)
      expect(failed.status).toBe(503)
    } finally {
      claimSpy.mockRestore()
    }

    expect(publishMock).not.toHaveBeenCalled()
    await expect(keyState(idempotencyKey)).resolves.toBe('pending')
    await expect(statusesWithText(text)).resolves.toHaveLength(1)

    await ageKey(idempotencyKey)
    const retried = await postStatus({ status: text }, idempotencyKey)

    expect(retried.status).toBe(200)
    expect(publishMock).toHaveBeenCalledTimes(1)
    await expect(keyState(idempotencyKey)).resolves.toBe('complete')
  })

  it.each([
    {
      outcome: 'accepted',
      queueError: null,
      firstStatus: 200
    },
    {
      outcome: 'refused',
      queueError: new Error('Queue unavailable'),
      firstStatus: 503
    }
  ])(
    'leaves the key publishing when its state write fails after the queue $outcome the job, and a stale retry queues the same job once',
    async ({ outcome, queueError, firstStatus }) => {
      const idempotencyKey = `idem-key-state-write-fails-${outcome}`
      const text = `State write failed after the queue ${outcome}`
      const publishMock = vi.mocked(getQueue().publish)
      if (queueError) publishMock.mockRejectedValueOnce(queueError)
      const stateSpy = vi
        .spyOn(database, 'setIdempotencyKeyState')
        .mockRejectedValueOnce(new Error('Database unavailable'))
      try {
        const first = await postStatus({ status: text }, idempotencyKey)
        expect(first.status).toBe(firstStatus)
      } finally {
        stateSpy.mockRestore()
      }
      expect(publishMock).toHaveBeenCalledTimes(1)
      const job = publishMock.mock.calls[0][0]
      await expect(keyState(idempotencyKey)).resolves.toBe('publishing')

      // A fresh 'publishing' key may still be waiting on the queue.
      const fresh = await postStatus({ status: text }, idempotencyKey)
      expect(fresh.status).toBe(409)
      expect(publishMock).toHaveBeenCalledTimes(1)

      await ageKey(idempotencyKey)
      const retried = await postStatus({ status: text }, idempotencyKey)
      expect(retried.status).toBe(200)
      expect(publishMock).toHaveBeenCalledTimes(2)
      expect(publishMock.mock.calls[1][0]).toEqual(job)
      await expect(keyState(idempotencyKey)).resolves.toBe('complete')

      const again = await postStatus({ status: text }, idempotencyKey)
      expect(again.status).toBe(200)
      expect(publishMock).toHaveBeenCalledTimes(2)
      await expect(statusesWithText(text)).resolves.toHaveLength(1)
    }
  )

  it('discards the status and its key without publishing when a step before the publish fails, so a retry with the key creates it', async () => {
    const idempotencyKey = 'idem-key-attachment-fails'
    const text = 'Discarded then retried #retried'
    const media = await createTestMedia('discarded-photo')
    const attachmentSpy = vi
      .spyOn(database, 'createAttachment')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    let discardedId: string
    try {
      const failed = await postStatus(
        { status: text, media_ids: [media!.id] },
        idempotencyKey
      )
      expect(failed.status).toBe(400)
      discardedId = attachmentSpy.mock.calls[0][0].statusId
    } finally {
      attachmentSpy.mockRestore()
    }

    expect(vi.mocked(getQueue().publish)).not.toHaveBeenCalled()
    await expect(statusesWithText(text)).resolves.toHaveLength(0)
    await expect(
      database.getIdempotencyKey({ actorId: ACTOR1_ID, key: idempotencyKey })
    ).resolves.toBeNull()
    for (const table of ['tags', 'attachments', 'timelines'] as const) {
      await expect(rowsForStatus(table, discardedId)).resolves.toEqual([])
    }

    const retried = await postStatus(
      { status: text, media_ids: [media!.id] },
      idempotencyKey
    )
    expect(retried.status).toBe(200)
    const created = await retried.json()
    expect(created.media_attachments).toHaveLength(1)
    expect(created.tags).toEqual([expect.objectContaining({ name: 'retried' })])
    await expect(statusesWithText(text)).resolves.toHaveLength(1)
  })

  it.each([
    { description: 'status', body: { status: 'Created but not loadable' } },
    {
      description: 'poll',
      body: {
        status: 'Created poll not loadable',
        poll: { options: ['Yes', 'No'], expires_in: 3600 }
      }
    }
  ])(
    'discards the $description without publishing when it cannot be loaded after its create',
    async ({ description, body }) => {
      const idempotencyKey = `idem-key-hydrate-null-${description}`
      const discardSpy = vi.spyOn(database, 'discardUnpublishedStatus')
      const getStatusSpy = vi
        .spyOn(database, 'getStatus')
        .mockResolvedValue(null)
      try {
        const failed = await postStatus(body, idempotencyKey)
        expect(failed.status).toBe(400)
        expect(discardSpy).toHaveBeenCalled()
      } finally {
        getStatusSpy.mockRestore()
        discardSpy.mockRestore()
      }

      expect(vi.mocked(getQueue().publish)).not.toHaveBeenCalled()
      await expect(statusesWithText(body.status)).resolves.toHaveLength(0)
      await expect(
        database.getIdempotencyKey({ actorId: ACTOR1_ID, key: idempotencyKey })
      ).resolves.toBeNull()
    }
  )

  it('discards the status without publishing when its emoji tags cannot be saved', async () => {
    const text = 'Emoji tags fail :blobcat:'
    const discardSpy = vi.spyOn(database, 'discardUnpublishedStatus')
    const emojiSpy = vi
      .spyOn(database, 'getCustomEmojis')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    try {
      const failed = await postStatus({ status: text }, 'idem-key-emoji-fails')
      expect(failed.status).toBe(400)
      expect(discardSpy).toHaveBeenCalled()
    } finally {
      emojiSpy.mockRestore()
      discardSpy.mockRestore()
    }

    expect(vi.mocked(getQueue().publish)).not.toHaveBeenCalled()
    await expect(statusesWithText(text)).resolves.toHaveLength(0)
  })

  it('discards the poll without publishing when its emoji tags cannot be saved', async () => {
    const text = 'Poll emoji tags fail :blobcat:'
    const idempotencyKey = 'idem-key-poll-emoji-fails'
    const discardSpy = vi.spyOn(database, 'discardUnpublishedStatus')
    const emojiSpy = vi
      .spyOn(database, 'getCustomEmojis')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    try {
      const failed = await postStatus(
        { status: text, poll: { options: ['Yes', 'No'], expires_in: 3600 } },
        idempotencyKey
      )
      expect(failed.status).toBe(400)
      expect(discardSpy).toHaveBeenCalled()
    } finally {
      emojiSpy.mockRestore()
      discardSpy.mockRestore()
    }

    await expect(statusesWithText(text)).resolves.toHaveLength(0)
    await expect(
      database.getIdempotencyKey({ actorId: ACTOR1_ID, key: idempotencyKey })
    ).resolves.toBeNull()
  })

  it('waits for every sibling insert to settle before discarding, so none lands after the discard', async () => {
    const text = 'Sibling inserts settle first'
    const [first, second] = await Promise.all([
      createTestMedia('sibling-first'),
      createTestMedia('sibling-second')
    ])
    const createAttachment = database.createAttachment.bind(database)
    const reached = createDeferred<void>()
    const gate = createDeferred<void>()
    const attachmentSpy = vi
      .spyOn(database, 'createAttachment')
      .mockImplementationOnce(async () => {
        reached.resolve()
        throw new Error('Database hiccup')
      })
      .mockImplementationOnce(async (params) => {
        await gate.promise
        return createAttachment(params)
      })
    const discardSpy = vi.spyOn(database, 'discardUnpublishedStatus')
    try {
      const pending = postStatus(
        { status: text, media_ids: [first!.id, second!.id] },
        'idem-key-sibling-settle'
      )
      await reached.promise
      await flushMicrotasks()
      expect(discardSpy).not.toHaveBeenCalled()

      gate.resolve()
      const failed = await pending
      expect(failed.status).toBe(400)
      expect(discardSpy).toHaveBeenCalled()
      const statusId = attachmentSpy.mock.calls[0][0].statusId
      await expect(rowsForStatus('attachments', statusId)).resolves.toEqual([])
    } finally {
      attachmentSpy.mockRestore()
      discardSpy.mockRestore()
    }
  })

  it('leaves the hashtag counter alone when it discards a post whose hashtags were never counted', async () => {
    const counterId = CounterKey.totalHashtag('neveruncounted')
    const counterValue = async () =>
      (
        await db
          .selectFrom('counters')
          .select('value')
          .where('id', '=', counterId)
          .executeTakeFirst()
      )?.value
    const counted = await postStatus({ status: 'Counted #neveruncounted' })
    expect(counted.status).toBe(200)
    await expect(counterValue()).resolves.toBe(1)

    const media = await createTestMedia('uncounted-photo')
    const attachmentSpy = vi
      .spyOn(database, 'createAttachment')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    try {
      const failed = await postStatus({
        status: 'Discarded #neveruncounted',
        media_ids: [media!.id]
      })
      expect(failed.status).toBe(400)
    } finally {
      attachmentSpy.mockRestore()
    }

    await expect(counterValue()).resolves.toBe(1)
  })

  it('counts hashtags before the publish, so a request that dies in an inline fan-out leaves them counted', async () => {
    const counterId = CounterKey.totalHashtag('countedfirst')
    const counterValue = async () =>
      (
        await db
          .selectFrom('counters')
          .select('value')
          .where('id', '=', counterId)
          .executeTakeFirst()
      )?.value
    let valueAtPublish: number | undefined
    vi.mocked(getQueue().publish).mockImplementationOnce(async () => {
      valueAtPublish = await counterValue()
    })

    const created = await postStatus({ status: 'Counted first #countedfirst' })

    expect(created.status).toBe(200)
    expect(valueAtPublish).toBe(1)
  })

  it('responds 409 while another process may still hold a pending key, and sends the post once the key is stale', async () => {
    const idempotencyKey = 'idem-key-pending-elsewhere'
    const body = { status: 'Pending elsewhere' }
    const created = await postStatus(body, idempotencyKey)
    expect(created.status).toBe(200)
    const { uri } = await created.json()
    await db
      .updateTable('idempotency_keys')
      .set({ state: 'pending' })
      .where('actorId', '=', ACTOR1_ID)
      .where('key', '=', idempotencyKey)
      .execute()
    const publishMock = vi.mocked(getQueue().publish)
    publishMock.mockClear()

    const inProgress = await postStatus(body, idempotencyKey)
    expect(inProgress.status).toBe(409)
    await expect(inProgress.json()).resolves.toEqual({
      error: expect.stringContaining('still being processed')
    })
    expect(publishMock).not.toHaveBeenCalled()

    await db
      .updateTable('idempotency_keys')
      .set({ createdAt: new Date(Date.now() - IDEMPOTENCY_PENDING_STALE_MS) })
      .where('actorId', '=', ACTOR1_ID)
      .where('key', '=', idempotencyKey)
      .execute()
    const stale = await postStatus(body, idempotencyKey)
    expect(stale.status).toBe(200)
    await expect(stale.json()).resolves.toMatchObject({ uri })
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: getHashFromString(uri),
        name: SEND_NOTE_JOB_NAME
      })
    )
    await expect(keyState(idempotencyKey)).resolves.toBe('complete')
    await expect(statusesWithText('Pending elsewhere')).resolves.toHaveLength(1)
  })

  it('returns the winner’s status to a create that lost the key claim to it', async () => {
    const idempotencyKey = 'idem-key-claim-loser'
    const body = { status: 'Claim winner' }
    const winner = await postStatus(body, idempotencyKey)
    expect(winner.status).toBe(200)
    const { id } = await winner.json()
    // Both pre-checks miss the key, as for a request that read it before the
    // winner committed, so this create reaches the claim and loses it.
    const keySpy = vi
      .spyOn(database, 'getIdempotencyKey')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    try {
      const loser = await postStatus(body, idempotencyKey)
      expect(loser.status).toBe(200)
      await expect(loser.json()).resolves.toMatchObject({ id })
    } finally {
      keySpy.mockRestore()
    }
    await expect(statusesWithText('Claim winner')).resolves.toHaveLength(1)
  })

  it('fails a create that lost the key claim to one that was then discarded, so the client retries', async () => {
    const idempotencyKey = 'idem-key-claim-loser-discarded'
    const body = { status: 'Claim winner discarded' }
    const winner = await postStatus(body, idempotencyKey)
    expect(winner.status).toBe(200)
    const createNoteWithResult = database.createNoteWithResult.bind(database)
    const keySpy = vi
      .spyOn(database, 'getIdempotencyKey')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    // The winner is discarded between the lost claim and the loser's read.
    const createSpy = vi
      .spyOn(database, 'createNoteWithResult')
      .mockImplementationOnce(async (params) => {
        const result = await createNoteWithResult(params)
        // A create is discarded only while its key is still 'pending'.
        await db
          .updateTable('idempotency_keys')
          .set({ state: 'pending' })
          .where('actorId', '=', ACTOR1_ID)
          .where('key', '=', idempotencyKey)
          .execute()
        await database.discardUnpublishedStatus({
          actorId: ACTOR1_ID,
          statusId: result.status.id,
          idempotencyKey
        })
        return result
      })
    try {
      const loser = await postStatus(body, idempotencyKey)
      expect(loser.status).toBe(400)
    } finally {
      keySpy.mockRestore()
      createSpy.mockRestore()
    }
    await expect(
      statusesWithText('Claim winner discarded')
    ).resolves.toHaveLength(0)
  })

  it('still returns the status when a best-effort step fails', async () => {
    const indexSpy = vi
      .spyOn(database, 'indexHashtagSearchDocuments')
      .mockRejectedValueOnce(new Error('Search unavailable'))
    try {
      const response = await postStatus(
        { status: 'Survives a search outage #resilient' },
        'idem-key-best-effort'
      )

      expect(response.status).toBe(200)
      const created = await response.json()
      expect(indexSpy).toHaveBeenCalled()
      expect(created.tags).toEqual([
        expect.objectContaining({ name: 'resilient' })
      ])
      expect(vi.mocked(getQueue().publish)).toHaveBeenCalledWith(
        expect.objectContaining({
          name: SEND_NOTE_JOB_NAME,
          data: expect.objectContaining({ statusId: created.uri })
        })
      )
    } finally {
      indexSpy.mockRestore()
    }
  })

  it('discards a poll and its key when a completion step fails, so a retry with the key creates it', async () => {
    const idempotencyKey = 'idem-key-poll-fails'
    const body = {
      status: 'Discarded poll',
      poll: { options: ['Yes', 'No'], expires_in: 3600 }
    }
    const getStatusSpy = vi
      .spyOn(database, 'getStatus')
      .mockRejectedValueOnce(new Error('Database hiccup'))
    try {
      const failed = await postStatus(body, idempotencyKey)
      expect(failed.status).toBe(400)
    } finally {
      getStatusSpy.mockRestore()
    }
    await expect(statusesWithText('Discarded poll')).resolves.toHaveLength(0)
    await expect(
      database.getIdempotencyKey({ actorId: ACTOR1_ID, key: idempotencyKey })
    ).resolves.toBeNull()

    const retried = await postStatus(body, idempotencyKey)
    expect(retried.status).toBe(200)
    await expect(statusesWithText('Discarded poll')).resolves.toHaveLength(1)
  })

  it('returns the original poll for a repeated Idempotency-Key and 422 for different poll content', async () => {
    const idempotencyKey = 'idem-key-poll-repeat'
    const body = {
      status: 'Idempotent poll',
      poll: { options: ['Red', 'Blue'], expires_in: 3600 }
    }

    const first = await postStatus(body, idempotencyKey)
    expect(first.status).toBe(200)
    const firstPoll = await first.json()
    const second = await postStatus(body, idempotencyKey)
    expect(second.status).toBe(200)
    await expect(second.json()).resolves.toMatchObject({ id: firstPoll.id })
    await expect(statusesWithText('Idempotent poll')).resolves.toHaveLength(1)

    const conflict = await postStatus(
      { ...body, poll: { ...body.poll, options: ['Red', 'Green'] } },
      idempotencyKey
    )
    expect(conflict.status).toBe(422)
    await expect(conflict.json()).resolves.toEqual({
      error: expect.stringContaining('Idempotency-Key')
    })
  })

  const NOTE_HASH_BASE = { status: 'Hashed note', visibility: 'public' }
  const POLL_HASH_BASE = {
    status: 'Hashed poll',
    poll: { options: ['One', 'Two'], expires_in: 3600 }
  }
  it.each([
    {
      description: 'status',
      base: NOTE_HASH_BASE,
      change: { status: 'Other' }
    },
    {
      description: 'media_ids',
      base: NOTE_HASH_BASE,
      change: { media_ids: ['1'] }
    },
    {
      description: 'fitness_file_id',
      base: NOTE_HASH_BASE,
      change: { fitness_file_id: 'fitness-1' }
    },
    {
      description: 'in_reply_to_id',
      base: NOTE_HASH_BASE,
      change: { in_reply_to_id: 'parent-1' }
    },
    {
      description: 'quoted_status_id',
      base: NOTE_HASH_BASE,
      change: { quoted_status_id: 'quoted-1' }
    },
    {
      description: 'quote_approval_policy',
      base: NOTE_HASH_BASE,
      change: { quote_approval_policy: 'followers' }
    },
    {
      description: 'visibility',
      base: NOTE_HASH_BASE,
      change: { visibility: 'unlisted' }
    },
    {
      description: 'spoiler_text',
      base: NOTE_HASH_BASE,
      change: { spoiler_text: 'cw' }
    },
    {
      description: 'sensitive',
      base: NOTE_HASH_BASE,
      change: { sensitive: true }
    },
    {
      description: 'language',
      base: NOTE_HASH_BASE,
      change: { language: 'th' }
    },
    {
      description: 'created_at',
      base: NOTE_HASH_BASE,
      change: { created_at: '2024-01-01T00:00:00.000Z' }
    },
    {
      description: 'poll options',
      base: POLL_HASH_BASE,
      change: { poll: { ...POLL_HASH_BASE.poll, options: ['One', 'Three'] } }
    },
    {
      description: 'poll expires_in',
      base: POLL_HASH_BASE,
      change: { poll: { ...POLL_HASH_BASE.poll, expires_in: 7200 } }
    },
    {
      description: 'poll multiple',
      base: POLL_HASH_BASE,
      change: { poll: { ...POLL_HASH_BASE.poll, multiple: true } }
    },
    {
      description: 'poll hide_totals',
      base: POLL_HASH_BASE,
      change: { poll: { ...POLL_HASH_BASE.poll, hide_totals: true } }
    }
  ])(
    'rejects a reused Idempotency-Key whose $description differs with 422',
    async ({ description, base, change }) => {
      const idempotencyKey = `idem-key-hash-${description}`
      const first = await postStatus(base, idempotencyKey)
      expect(first.status).toBe(200)

      const changed = await postStatus({ ...base, ...change }, idempotencyKey)
      expect(changed.status).toBe(422)
      await expect(changed.json()).resolves.toEqual({
        error: expect.stringContaining('Idempotency-Key')
      })
    }
  )

  it('returns the original status for a legacy key saved without a content hash, whatever the body', async () => {
    const original = await postStatus({ status: 'Legacy keyed status' })
    expect(original.status).toBe(200)
    const originalStatus = await original.json()
    await seedIdempotencyKey(db, {
      actorId: ACTOR1_ID,
      key: 'idem-key-legacy-null-hash',
      statusId: originalStatus.uri
    })

    const response = await postStatus(
      { status: 'A different body' },
      'idem-key-legacy-null-hash'
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      id: originalStatus.id
    })
    await expect(statusesWithText('A different body')).resolves.toHaveLength(0)
  })

  it.each([
    {
      description: 'a poll',
      extra: { poll: { options: ['Ride', 'Run'], expires_in: 3600 } }
    },
    {
      description: 'scheduled_at',
      extra: {
        scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      }
    }
  ])(
    'rejects fitness_file_id combined with $description with 422',
    async ({ extra }) => {
      const fitnessFile = await database.createFitnessFile({
        actorId: ACTOR1_ID,
        fileName: 'combined.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1024,
        path: `fitness/combined-${Object.keys(extra)[0]}.fit`
      })

      const response = await postStatus({
        status: 'Fitness combined with something else',
        fitness_file_id: fitnessFile!.id,
        ...extra
      })

      expect(response.status).toBe(422)
      await expect(
        statusesWithText('Fitness combined with something else')
      ).resolves.toHaveLength(0)
    }
  )

  describe('who can quote a new post', () => {
    const create = async (body: Record<string, unknown>) => {
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({ status: 'Who can quote this?', ...body }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(200)
      return (await response.json()).quote_approval.automatic
    }

    afterEach(async () => {
      await database.updateActor({
        actorId: ACTOR1_ID,
        defaultQuotePolicy: 'public'
      })
    })

    it.each([
      ['note', {}],
      ['poll', { poll: { options: ['a', 'b'], expires_in: 3600 } }]
    ])(
      'is what was asked for, else the author’s default, for a %s',
      async (_, body) => {
        await expect(
          create({ ...body, quote_approval_policy: 'nobody' })
        ).resolves.toEqual([])

        await database.updateActor({
          actorId: ACTOR1_ID,
          defaultQuotePolicy: 'nobody'
        })
        await expect(create(body)).resolves.toEqual([])
        await expect(
          create({ ...body, quote_approval_policy: 'followers' })
        ).resolves.toEqual(['followers'])
      }
    )
  })

  it('accepts fitness_file_id and quote_approval_policy extensions on POST /api/v1/statuses', async () => {
    const fitnessFile = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      fileName: 'ride.fit',
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 4096,
      path: 'fitness/ride.fit'
    })
    expect(fitnessFile).toBeDefined()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: '',
          fitness_file_id: fitnessFile!.id,
          quote_approval_policy: 'followers'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.fitness).toMatchObject({
      id: fitnessFile!.id,
      fileName: 'ride.fit',
      fileType: 'fit'
    })
    expect(body.quote_approval).toMatchObject({
      automatic: ['followers']
    })

    const invalidPolicyResponse = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Invalid quote policy',
          quote_approval_policy: 'invalid-policy'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )
    expect(invalidPolicyResponse.status).toBe(422)
  })

  it('records the OAuth client as the application on a token-created status', async () => {
    await db
      .insertInto('oauthClient')
      .values({
        id: 'oauth-client-row-1',
        clientId: 'client-test-app',
        name: 'Test App',
        uri: null,
        redirectUris: JSON.stringify(['https://app.example.com/callback']),
        scopes: JSON.stringify(['write'])
      })
      .execute()
    await db
      .insertInto('oauthAccessToken')
      .values({
        id: 'oauth-access-token-1',
        token: hashToken('app-write-token'),
        clientId: 'client-test-app',
        referenceId: ACTOR1_ID,
        expiresAt: new Date(Date.now() + 3600000),
        scopes: JSON.stringify(['write'])
      })
      .execute()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({ status: 'Posted via an app token' }),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer app-write-token'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.application).toEqual({
      name: 'Test App',
      website: null
    })
  })

  it('records the OAuth client application on a token-created poll, including the client website', async () => {
    await db
      .insertInto('oauthClient')
      .values({
        id: 'oauth-client-row-2',
        clientId: 'client-poll-app',
        name: 'Poll App',
        uri: 'https://poll.example.com',
        redirectUris: JSON.stringify(['https://poll.example.com/callback']),
        scopes: JSON.stringify(['write'])
      })
      .execute()
    await db
      .insertInto('oauthAccessToken')
      .values({
        id: 'oauth-access-token-2',
        token: hashToken('poll-write-token'),
        clientId: 'client-poll-app',
        referenceId: ACTOR1_ID,
        expiresAt: new Date(Date.now() + 3600000),
        scopes: JSON.stringify(['write'])
      })
      .execute()

    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({
          status: 'Which option do you prefer?',
          poll: { options: ['a', 'b'], expires_in: 3600 }
        }),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer poll-write-token'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.poll).not.toBeNull()
    expect(mastodonStatus.application).toEqual({
      name: 'Poll App',
      website: 'https://poll.example.com'
    })
  })

  it('leaves application null for a web-session created status', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        body: JSON.stringify({ status: 'Posted from the web session' }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const mastodonStatus = await response.json()
    expect(mastodonStatus.application).toBeNull()
  })

  describe('created_at backdating', () => {
    const postStatus = (body: Record<string, unknown>) =>
      POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

    it('backdates the status, its publicId, its attachments and the federated note', async () => {
      const media = await database.createMedia({
        actorId: ACTOR1_ID,
        original: {
          path: 'medias/backdated-album-photo.webp',
          bytes: 2048,
          mimeType: 'image/jpeg',
          metaData: { width: 640, height: 480 },
          fileName: 'backdated-album-photo.jpg'
        }
      })
      expect(media).not.toBeNull()

      const response = await postStatus({
        status: 'Photos from the weekend ride',
        media_ids: [media!.id],
        // Same instant as 2026-06-14T18:30:00.000Z, given with an offset.
        created_at: '2026-06-14T20:30:00+02:00'
      })

      expect(response.status).toBe(200)
      const mastodonStatus = await response.json()
      const backdatedAt = Date.parse('2026-06-14T18:30:00.000Z')
      expect(mastodonStatus.created_at).toBe('2026-06-14T18:30:00.000Z')
      // updatedAt is the real write time, but a backdated status is not an edit.
      expect(mastodonStatus.edited_at).toBeNull()

      const status = (await database.getStatus({
        statusId: mastodonStatus.uri,
        withReplies: false
      })) as StatusNote
      expect(status.createdAt).toBe(backdatedAt)
      // The UUIDv7 publicId embeds the backdated time, so id order and
      // createdAt order agree on every timeline.
      expect(mastodonStatus.id).toBe(status.publicId)
      expect(getPublicIdTimestamp(mastodonStatus.id)).toBe(backdatedAt)
      expect(status.attachments.map((item) => item.createdAt)).toEqual([
        backdatedAt
      ])
      expect(getNoteFromStatus(status)?.published).toBe(
        '2026-06-14T18:30:00.000Z'
      )
    })

    it('backdates a poll', async () => {
      const response = await postStatus({
        status: 'Which route next year?',
        poll: { options: ['Coast', 'Mountains'], expires_in: 3600 },
        created_at: '2026-06-14T18:30:00Z'
      })

      expect(response.status).toBe(200)
      const mastodonStatus = await response.json()
      expect(mastodonStatus.created_at).toBe('2026-06-14T18:30:00.000Z')
      expect(getPublicIdTimestamp(mastodonStatus.id)).toBe(
        Date.parse('2026-06-14T18:30:00Z')
      )
      expect(mastodonStatus.poll).not.toBeNull()
    })

    it('accepts created_at from a form-encoded body', async () => {
      const body = new URLSearchParams()
      body.set('status', 'Backdated from a form client')
      body.set('created_at', '2026-06-14T18:30:00Z')

      const response = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      const mastodonStatus = await response.json()
      expect(mastodonStatus.created_at).toBe('2026-06-14T18:30:00.000Z')
    })

    it('rejects an invalid created_at', async () => {
      const response = await postStatus({
        status: 'Rejected backdated status',
        created_at: 'last saturday'
      })

      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({
        error: CREATED_AT_INVALID_ERROR
      })
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('rejects created_at combined with scheduled_at', async () => {
      const response = await postStatus({
        status: 'Both backdated and scheduled',
        created_at: '2026-06-14T18:30:00Z',
        scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      })

      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({
        error: CREATED_AT_WITH_SCHEDULED_AT_ERROR
      })
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('refuses scheduled_at when the queue drops delayed jobs', async () => {
      const publish = vi.fn()
      vi.mocked(getQueue).mockReturnValueOnce({
        runsInline: true,
        dropsDelayedJobs: true,
        publish,
        handle: vi.fn()
      })

      const response = await postStatus({
        status: 'Scheduled without a delayed queue',
        scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      })

      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({
        error: SCHEDULED_STATUSES_UNAVAILABLE_ERROR
      })
      expect(publish).not.toHaveBeenCalled()
    })
  })

  describe('immediate link preview cards', () => {
    it('returns Status.card immediately on POST and clears it on PUT when the link is removed', async () => {
      const youtubeUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      await database.upsertLinkPreview({
        urlHash: getHashFromString(youtubeUrl),
        url: youtubeUrl,
        type: 'video',
        title: 'Cached YouTube Video',
        description: 'Video description',
        siteName: 'YouTube',
        authorName: null,
        authorUrl: null,
        imageUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        imageWidth: 480,
        imageHeight: 360,
        publishedAt: null,
        fetchStatus: 'completed',
        error: null
      })

      const postRes = await POST(
        new NextRequest('https://llun.test/api/v1/statuses', {
          method: 'POST',
          body: JSON.stringify({
            status: `Check out ${youtubeUrl}`
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

      expect(postRes.status).toBe(200)
      const created = await postRes.json()
      expect(created.card).toMatchObject({
        url: youtubeUrl,
        title: 'Cached YouTube Video',
        description: 'Video description',
        type: 'video',
        provider_name: 'YouTube',
        image: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        width: 480,
        height: 360
      })

      const putRes = await updateStatus(
        new NextRequest(`https://llun.test/api/v1/statuses/${created.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            status: 'Edited to remove the link'
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({ id: created.id }) }
      )

      expect(putRes.status).toBe(200)
      const updated = await putRes.json()
      expect(updated.card).toBeNull()
    })
  })
})

describe('GET /api/v1/statuses', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
  })

  it('returns readable statuses in request order and filters out missing ids', async () => {
    const firstId = `${ACTOR1_ID}/statuses/post-1`
    const secondId = `${ACTOR1_ID}/statuses/post-2`

    const req = new NextRequest(
      `https://llun.test/api/v1/statuses?id[]=${urlToId(firstId)}&id[]=${urlToId(secondId)}&id[]=missing`
    )
    const response = await GET(req, { params: Promise.resolve({}) })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.map((s: { id: string }) => s.id)).toEqual([
      await statusPublicId(database, firstId),
      await statusPublicId(database, secondId)
    ])
  })

  it('resolves a whole batch of publicIds with a single database lookup', async () => {
    const spy = vi.spyOn(database, 'getStatusIdsByPublicIds')
    const publicIds = Array.from({ length: 25 }, () => generatePublicId())
    const req = new NextRequest(
      `https://llun.test/api/v1/statuses?${publicIds
        .map((publicId) => `id[]=${publicId}`)
        .join('&')}`
    )
    const response = await GET(req, { params: Promise.resolve({}) })
    expect(response.status).toBe(200)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ publicIds })
    spy.mockRestore()
  })

  it('truncates an over-cap id list to MAX_BATCH_STATUSES instead of failing', async () => {
    const spy = vi.spyOn(database, 'getStatusIdsByPublicIds')
    const publicIds = Array.from({ length: MAX_BATCH_STATUSES + 20 }, () =>
      generatePublicId()
    )
    const req = new NextRequest(
      `https://llun.test/api/v1/statuses?${publicIds
        .map((publicId) => `id[]=${publicId}`)
        .join('&')}`
    )
    const response = await GET(req, { params: Promise.resolve({}) })
    expect(response.status).toBe(200)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({
      publicIds: publicIds.slice(0, MAX_BATCH_STATUSES)
    })
    spy.mockRestore()
  })

  it('excludes a direct status by another actor that the authenticated actor cannot read', async () => {
    const privateStatusId = `${ACTOR2_ID}/statuses/direct-to-actor3-only`
    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR2_ID,
      to: [ACTOR3_ID],
      cc: [],
      text: 'Direct message to actor3 only'
    })

    const req = new NextRequest(
      `https://llun.test/api/v1/statuses?id[]=${urlToId(privateStatusId)}`
    )
    const response = await GET(req, { params: Promise.resolve({}) })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.map((s: { id: string }) => s.id)).not.toContain(
      urlToId(privateStatusId)
    )
  })
})
