import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { BlueskyLockTimeoutError } from '@/lib/services/bluesky/client'
import { BLUESKY_OWN_EDIT_RATE_LIMIT_MESSAGE } from '@/lib/services/bluesky/ownPostEdit'
import { BLUESKY_EDIT_LOCK_PREFIX } from '@/lib/services/bluesky/postEdit'
import {
  BLUESKY_EDIT_REFUSED_MESSAGE,
  BLUESKY_REPLY_LOCK_PREFIX
} from '@/lib/services/bluesky/reply'
import { getQueue } from '@/lib/services/queue'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { statusPublicId } from '@/lib/stub/publicIds'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import { seedActor3 } from '@/lib/stub/seed/actor3'
import { FollowStatus } from '@/lib/types/domain/follow'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { BLUESKY_EDIT_REASONS } from '@/lib/utils/blueskyEditEligibility'
import { urlToId } from '@/lib/utils/urlToId'

import { DELETE, GET, PUT } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', async () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', async () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/agent')>()),
  getBlueskyAgent: vi.fn().mockResolvedValue(null)
}))

vi.mock('@/lib/services/queue', async () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

// No `deleteStatus` here on purpose: status deletion federates through
// SendDeleteNoteJob now, so the request path never reaches the sender.
vi.mock('@/lib/activities', async () => ({
  sendLike: vi.fn().mockResolvedValue(undefined),
  sendUndoLike: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/medias', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/medias')>()),
  deleteMediaFile: vi.fn().mockResolvedValue(true)
}))

vi.mock('@/lib/config', async () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

/**
 * Tests for GET /api/v1/statuses/[id]
 *
 * This tests the underlying Mastodon status format returned by the API.
 * The actual API handler with authentication is tested separately.
 */
describe('GET /api/v1/statuses/[id]', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
  })

  afterAll(async () => {
    if (!database) return
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
  })

  describe('status retrieval and format', () => {
    it('allows anonymous reads for public statuses', async () => {
      mockGetServerSession.mockResolvedValue(null)

      const statusId = `${ACTOR1_ID}/statuses/post-1`
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(200)

      const data = await response.json()
      expect(data).toMatchObject({
        id: await statusPublicId(database, statusId),
        uri: statusId,
        visibility: 'public'
      })
    })

    it('returns not found for anonymous reads of followers-only statuses', async () => {
      mockGetServerSession.mockResolvedValue(null)

      const statusId = `${ACTOR1_ID}/statuses/api-private-anonymous-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Private anonymous read target',
        to: [`${ACTOR1_ID}/followers`],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(404)
    })

    it('shows a Bluesky post to signed-in viewers only', async () => {
      const did = `did:plc:${'g'.repeat(24)}`
      const actorId = (await database.upsertBlueskyActor({
        did,
        handle: 'getstatus.bsky.social'
      })) as string
      const { statusId } = (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/one`,
        cid: 'cid-get',
        did,
        rkey: 'one',
        actorId,
        text: '<p>Stored Bluesky post</p>',
        createdAt: Date.now(),
        attachments: []
      }))!
      const get = () =>
        GET(
          new NextRequest(
            `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
          ),
          { params: Promise.resolve({ id: urlToId(statusId) }) }
        )

      expect((await get()).status).toBe(200)
      mockGetServerSession.mockResolvedValue(null)
      expect((await get()).status).toBe(404)
    })

    it('allows the status owner to read followers-only statuses', async () => {
      const statusId = `${ACTOR1_ID}/statuses/api-private-owner-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Private owner read target',
        to: [`${ACTOR1_ID}/followers`],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(200)

      const data = await response.json()
      expect(data.visibility).toBe('private')
    })

    it('allows accepted followers to read followers-only statuses', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor2.email }
      })

      await database.createFollow({
        actorId: ACTOR2_ID,
        targetActorId: ACTOR1_ID,
        inbox: `${ACTOR1_ID}/inbox`,
        sharedInbox: `https://${TEST_DOMAIN}/inbox`,
        status: FollowStatus.enum.Accepted
      })

      const statusId = `${ACTOR1_ID}/statuses/api-private-follower-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Private follower read target',
        to: [`${ACTOR1_ID}/followers`],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(200)

      const data = await response.json()
      expect(data.visibility).toBe('private')
    })

    it('returns not found for authenticated non-followers reading followers-only statuses by id', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor3.email }
      })

      const statusId = `${ACTOR1_ID}/statuses/api-private-non-follower-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Private non-follower read target',
        to: [`${ACTOR1_ID}/followers`],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(404)
    })

    it('returns not found for authenticated non-recipients of direct statuses', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor2.email }
      })

      const statusId = `${ACTOR1_ID}/statuses/api-direct-non-recipient-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Direct non-recipient read target',
        to: ['https://llun.test/users/third-user'],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(404)
    })

    it('allows direct recipients to read direct statuses', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor2.email }
      })

      const statusId = `${ACTOR1_ID}/statuses/api-direct-recipient-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Direct recipient read target',
        to: [ACTOR2_ID],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(200)

      const data = await response.json()
      expect(data.visibility).toBe('direct')
    })
  })

  describe('format=activities_next', () => {
    const get = (statusId: string, format?: string) =>
      GET(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}${
            format ? `?format=${format}` : ''
          }`
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

    it('returns the web domain status for a readable status', async () => {
      const statusId = `${ACTOR1_ID}/statuses/api-web-format-read`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Web format read target',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const response = await get(statusId, 'activities_next')

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.status).toMatchObject({
        id: statusId,
        type: 'Note',
        text: 'Web format read target'
      })
      // The web shape carries the server-rendered HTML the feeds render.
      expect(typeof data.status.sanitizedHtml).toBe('string')
      // Not the Mastodon entity.
      expect(data.uri).toBeUndefined()
    })

    it('returns 404 for a followers-only status the viewer cannot read', async () => {
      mockGetServerSession.mockResolvedValue(null)

      const statusId = `${ACTOR1_ID}/statuses/api-web-format-private`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Web format private target',
        to: [`${ACTOR1_ID}/followers`],
        cc: []
      })

      const response = await get(statusId, 'activities_next')

      expect(response.status).toBe(404)
    })

    it('returns 404 for a missing status', async () => {
      const response = await get(
        `${ACTOR1_ID}/statuses/api-web-format-missing`,
        'activities_next'
      )

      expect(response.status).toBe(404)
    })

    it('keeps the Mastodon shape without a format', async () => {
      const statusId = `${ACTOR1_ID}/statuses/api-web-format-mastodon`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Mastodon shape target',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const response = await get(statusId)

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.uri).toBe(statusId)
      expect(data.status).toBeUndefined()
    })

    it('keeps the Mastodon shape for an unknown format', async () => {
      const statusId = `${ACTOR1_ID}/statuses/api-web-format-unknown`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        text: 'Unknown format target',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const response = await get(statusId, 'unknown')

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.uri).toBe(statusId)
      expect(data.status).toBeUndefined()
    })
  })

  describe('Bluesky delete and edit', () => {
    const OWN_DID = `did:plc:${'d'.repeat(24)}`
    const OTHER_DID = `did:plc:${'e'.repeat(24)}`

    const storeBluesky = async (did: string, handle: string, rkey: string) => {
      const actorId = (await database.upsertBlueskyActor({
        did,
        handle
      })) as string
      const uri = `at://${did}/app.bsky.feed.post/${rkey}`
      const { statusId } = (await database.upsertBlueskyPost({
        uri,
        cid: `cid-${rkey}`,
        did,
        rkey,
        actorId,
        text: `<p>Bluesky post ${rkey}</p>`,
        createdAt: Date.now(),
        attachments: []
      }))!
      return { statusId, uri }
    }

    afterEach(async () => {
      await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
    })

    it('deletes the viewer own Bluesky post on the PDS and locally without ActivityPub delivery', async () => {
      const { statusId } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3kowndel1'
      )
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: OWN_DID,
        handle: 'own.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const post = vi.fn().mockResolvedValue({})
      vi.mocked(getBlueskyAgent).mockResolvedValueOnce({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get: vi.fn(),
        post
      } as unknown as BlueskyAgent)

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.uri).toBe(statusId)
      expect(data.text).toBe('Bluesky post 3kowndel1')
      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.post',
        rkey: '3kowndel1'
      })
      expect(await database.getStatus({ statusId })).toBeNull()
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('maps PDS failures on Bluesky delete to 502 and keeps the local row', async () => {
      const { statusId } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3kowndel502'
      )
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: OWN_DID,
        handle: 'own.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      vi.mocked(getBlueskyAgent).mockResolvedValueOnce({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get: vi.fn(),
        post: vi
          .fn()
          .mockRejectedValue(
            new BlueskyRequestError('com.atproto.repo.deleteRecord', 503)
          )
      } as unknown as BlueskyAgent)

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(502)
      expect(await database.getStatus({ statusId })).not.toBeNull()
    })

    it('returns 403 when deleting another user Bluesky post', async () => {
      const { statusId } = await storeBluesky(
        OTHER_DID,
        'other.bsky.social',
        '3kotherdel'
      )
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: OWN_DID,
        handle: 'own.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(403)
      expect(await database.getStatus({ statusId })).not.toBeNull()
    })

    it('undoes the caller own local-only boost of a Bluesky post via unrepostBlueskyPost without ActivityPub delivery', async () => {
      const { statusId: blueskyPostId } = await storeBluesky(
        OTHER_DID,
        'other.bsky.social',
        '3kownboost'
      )
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: OWN_DID,
        handle: 'own.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const announceId = `${ACTOR1_ID}/statuses/bsky-boost-delete-own`
      await database.createAnnounce({
        id: announceId,
        actorId: ACTOR1_ID,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatusId: blueskyPostId
      })
      await database.createBlueskyInteraction({
        actorId: ACTOR1_ID,
        statusId: blueskyPostId,
        kind: 'repost',
        uri: `at://${OWN_DID}/app.bsky.feed.repost/3kownrepost`
      })
      const post = vi.fn().mockResolvedValue({})
      const get = vi.fn().mockResolvedValue({ posts: [{ viewer: {} }] })
      vi.mocked(getBlueskyAgent).mockResolvedValueOnce({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post
      } as unknown as BlueskyAgent)

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(announceId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(announceId) }) }
      )

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        uri: announceId,
        reblog: expect.objectContaining({
          uri: blueskyPostId
        })
      })
      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.feed.repost',
        rkey: '3kownrepost'
      })
      expect(await database.getStatus({ statusId: announceId })).toBeNull()
      expect(
        await database.getBlueskyInteraction({
          actorId: ACTOR1_ID,
          statusId: blueskyPostId,
          kind: 'repost'
        })
      ).toBeNull()
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('returns 403 when deleting another actor boost of a Bluesky post', async () => {
      const { statusId: blueskyPostId } = await storeBluesky(
        OTHER_DID,
        'other.bsky.social',
        '3kotherboost'
      )
      const otherAnnounceId = `${ACTOR2_ID}/statuses/bsky-boost-delete-other`
      await database.createAnnounce({
        id: otherAnnounceId,
        actorId: ACTOR2_ID,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatusId: blueskyPostId
      })

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(otherAnnounceId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(otherAnnounceId) }) }
      )

      expect(response.status).toBe(403)
      expect(
        await database.getStatus({ statusId: otherAnnounceId })
      ).not.toBeNull()
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('maps Bluesky errors when deleting caller own boost of a Bluesky post', async () => {
      const { statusId: blueskyPostId } = await storeBluesky(
        OTHER_DID,
        'other.bsky.social',
        '3kboost502'
      )
      const announceId = `${ACTOR1_ID}/statuses/bsky-boost-delete-fail`
      await database.createAnnounce({
        id: announceId,
        actorId: ACTOR1_ID,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatusId: blueskyPostId
      })
      await database.createBlueskyInteraction({
        actorId: ACTOR1_ID,
        statusId: blueskyPostId,
        kind: 'repost',
        uri: `at://${OWN_DID}/app.bsky.feed.repost/3kfail`
      })
      vi.mocked(getBlueskyAgent).mockResolvedValueOnce({
        did: OWN_DID,
        pdsUrl: 'https://pds.example.net/',
        get: vi.fn(),
        post: vi
          .fn()
          .mockRejectedValue(
            new BlueskyRequestError('com.atproto.repo.deleteRecord', 503)
          )
      } as unknown as BlueskyAgent)

      const response = await DELETE(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(announceId)}`,
          { method: 'DELETE', headers: { Origin: 'https://llun.test' } }
        ),
        { params: Promise.resolve({ id: urlToId(announceId) }) }
      )

      expect(response.status).toBe(502)
      expect(await database.getStatus({ statusId: announceId })).not.toBeNull()
    })

    it('refuses editing a Bluesky post with 422', async () => {
      const { statusId } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditbsky'
      )

      const response = await PUT(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://llun.test'
            },
            body: JSON.stringify({ status: 'Edited text' })
          }
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: BLUESKY_EDIT_REFUSED_MESSAGE
      })
    })

    const linkOwnAccount = async () => {
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: OWN_DID,
        handle: 'own.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      await database.setBlueskySession({
        did: OWN_DID,
        session: 'encrypted',
        canEditPosts: true
      })
    }

    const putText = (statusId: string, body: object) =>
      PUT(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(statusId)}`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://llun.test'
            },
            body: JSON.stringify(body)
          }
        ),
        { params: Promise.resolve({ id: urlToId(statusId) }) }
      )

    it('queues the edit of the viewer’s own Bluesky post and answers it edited', async () => {
      const { statusId, uri } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditown'
      )
      await linkOwnAccount()

      const response = await putText(statusId, { status: 'Edited text' })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.text).toBe('Edited text')
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending',
        statusId
      })
      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      // Stored once Bluesky shows it.
      expect(await database.getStatus({ statusId })).toMatchObject({
        text: '<p>Bluesky post 3keditown</p>'
      })
    })

    it('answers why Bluesky would not take the edit', async () => {
      const { statusId, uri } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditowncw'
      )
      await linkOwnAccount()

      const response = await putText(statusId, {
        status: 'Edited text',
        spoiler_text: 'spoilers'
      })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: 'Bluesky can’t change a content warning.'
      })
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('takes a client’s echo of the post’s own visibility, refusing a change', async () => {
      const { statusId, uri } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditownvis'
      )
      await linkOwnAccount()

      const narrowed = await putText(statusId, {
        status: 'Edited text',
        visibility: 'private'
      })
      expect(narrowed.status).toBe(422)
      await expect(narrowed.json()).resolves.toEqual({
        error: BLUESKY_EDIT_REFUSED_MESSAGE
      })
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()

      const echoed = await putText(statusId, {
        status: 'Edited text',
        visibility: 'public'
      })
      expect(echoed.status).toBe(200)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
    })

    it('refuses a poll in the edit of the viewer’s own Bluesky post', async () => {
      const { statusId, uri } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditownpoll'
      )
      await linkOwnAccount()

      const response = await putText(statusId, {
        status: 'Edited text',
        poll: { options: ['Yes', 'No'], expires_in: 3600 }
      })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: BLUESKY_EDIT_REFUSED_MESSAGE
      })
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      expect(getQueue().publish).not.toHaveBeenCalled()
    })

    it('answers 429 when the account’s Bluesky edit budget is spent', async () => {
      const { statusId, uri } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditownrate'
      )
      await linkOwnAccount()
      const spy = vi.spyOn(database, 'consumeRateLimit').mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 60,
        limit: 30,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 900
      })
      try {
        const response = await putText(statusId, { status: 'Edited text' })

        expect(response.status).toBe(429)
        await expect(response.json()).resolves.toEqual({
          error: BLUESKY_OWN_EDIT_RATE_LIMIT_MESSAGE
        })
        expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      } finally {
        spy.mockRestore()
      }
    })

    it('answers 409 when the post’s edit lock times out, and 500 for an unknown failure', async () => {
      const { statusId } = await storeBluesky(
        OWN_DID,
        'own.bsky.social',
        '3keditownlock'
      )
      await linkOwnAccount()
      const spy = vi.spyOn(database, 'claimBlueskyPostEdit')
      try {
        // Only the edit's own lock is the post's edit being taken.
        spy.mockRejectedValueOnce(
          new BlueskyLockTimeoutError(`${BLUESKY_EDIT_LOCK_PREFIX}at://x`)
        )
        const busy = await putText(statusId, { status: 'Edited text' })
        expect(busy.status).toBe(409)
        await expect(busy.json()).resolves.toEqual({
          error: BLUESKY_EDIT_REASONS.alreadyEdited
        })

        spy.mockRejectedValueOnce(
          new BlueskyLockTimeoutError(`${BLUESKY_REPLY_LOCK_PREFIX}actor`)
        )
        const otherLock = await putText(statusId, { status: 'Edited text' })
        expect(otherLock.status).toBe(500)

        spy.mockRejectedValueOnce(new Error('boom'))
        const unknown = await putText(statusId, { status: 'Edited text' })
        expect(unknown.status).toBe(500)
        await expect(unknown.json()).resolves.toEqual({
          error: 'Internal Server Error'
        })
      } finally {
        spy.mockRestore()
      }
    })

    it('still refuses another account’s Bluesky post', async () => {
      const { statusId, uri } = await storeBluesky(
        OTHER_DID,
        'other.bsky.social',
        '3keditother'
      )
      await linkOwnAccount()

      const response = await putText(statusId, { status: 'Edited text' })

      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: BLUESKY_EDIT_REFUSED_MESSAGE
      })
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })
  })
})
