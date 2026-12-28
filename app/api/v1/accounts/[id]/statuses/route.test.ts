import { NextRequest } from 'next/server'

import { POST as pinStatus } from '@/app/api/v1/statuses/[id]/pin/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getPublicAuthorFeed } from '@/lib/services/bluesky/appview'
import { blueskyPostId } from '@/lib/services/bluesky/records'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { statusPublicId } from '@/lib/stub/publicIds'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID, seedActor3 } from '@/lib/stub/seed/actor3'
import { ACTOR4_ID } from '@/lib/stub/seed/actor4'
import { ACTOR5_ID } from '@/lib/stub/seed/actor5'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { FollowStatus } from '@/lib/types/domain/follow'
import { type Status, StatusType } from '@/lib/types/domain/status'
import type { TimelineContext } from '@/lib/types/domain/timeline'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

import { GET } from './route'

const mockGetServerSession = vi.fn()
const mockStoredToken = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const mockGetRemoteActorStatuses = vi.fn()
vi.mock('@/lib/services/mastodon/getRemoteActorStatuses', () => ({
  getRemoteActorStatuses: (...params: unknown[]) =>
    mockGetRemoteActorStatuses(...params)
}))

vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  getPublicAuthorFeed: vi.fn()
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

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const createRequest = (
  query = '',
  init?: ConstructorParameters<typeof NextRequest>[1]
) =>
  new NextRequest(
    `https://llun.test/api/v1/accounts/${urlToId(ACTOR1_ID)}/statuses${query}`,
    init
  )

describe('GET /api/v1/accounts/[id]/statuses', () => {
  const { database, db, prepare } = createTestDatabase()

  let localActorCounter = 0
  const createLocalActor = async (prefix = 'account') => {
    localActorCounter += 1
    const username = `${prefix}${localActorCounter}`
    const actorId = `https://${TEST_DOMAIN}/users/${username}`
    await database.createActor({
      actorId,
      username,
      domain: TEST_DOMAIN,
      followersUrl: `${actorId}/followers`,
      inboxUrl: `${actorId}/inbox`,
      sharedInboxUrl: `https://${TEST_DOMAIN}/inbox`,
      publicKey: 'publicKey',
      // What makes the actor local (`isLocalActor`).
      privateKey: 'privateKey',
      createdAt: Date.now()
    })
    return actorId
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    vi.spyOn(database, 'getOAuthAccessTokenByHash').mockImplementation(() =>
      mockStoredToken()
    )
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue(null)
    mockGetRemoteActorStatuses.mockResolvedValue([])
  })

  it('allows anonymous reads but only returns public and unlisted statuses', async () => {
    const publicStatusId = `${ACTOR1_ID}/statuses/account-public-read`
    const unlistedStatusId = `${ACTOR1_ID}/statuses/account-unlisted-read`
    const privateStatusId = `${ACTOR1_ID}/statuses/account-private-read`
    const directStatusId = `${ACTOR1_ID}/statuses/account-direct-read`

    await database.createNote({
      id: publicStatusId,
      url: publicStatusId,
      actorId: ACTOR1_ID,
      text: 'Account public read',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    await database.createNote({
      id: unlistedStatusId,
      url: unlistedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account unlisted read',
      to: [`${ACTOR1_ID}/followers`],
      cc: [ACTIVITY_STREAM_PUBLIC]
    })
    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR1_ID,
      text: 'Account private read',
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })
    await database.createNote({
      id: directStatusId,
      url: directStatusId,
      actorId: ACTOR1_ID,
      text: 'Account direct read',
      to: [ACTOR2_ID],
      cc: []
    })

    const response = await GET(createRequest('?limit=40'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toContain(publicStatusId)
    expect(uris).toContain(unlistedStatusId)
    expect(uris).not.toContain(privateStatusId)
    expect(uris).not.toContain(directStatusId)
  })

  it('allows the owner to read their non-public account statuses', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })

    const privateStatusId = `${ACTOR1_ID}/statuses/account-private-owner-read`
    const directStatusId = `${ACTOR1_ID}/statuses/account-direct-owner-read`

    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR1_ID,
      text: 'Account private owner read',
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })
    await database.createNote({
      id: directStatusId,
      url: directStatusId,
      actorId: ACTOR1_ID,
      text: 'Account direct owner read',
      to: [ACTOR2_ID],
      cc: []
    })

    const response = await GET(createRequest('?limit=40'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toContain(privateStatusId)
    expect(uris).toContain(directStatusId)
  })

  it('allows accepted followers to read followers-only account statuses', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor2.email }
    })

    await database.createFollow({
      actorId: ACTOR2_ID,
      targetActorId: ACTOR1_ID,
      inbox: `${ACTOR2_ID}/inbox`,
      sharedInbox: `https://${TEST_DOMAIN}/inbox`,
      status: FollowStatus.enum.Accepted
    })

    const privateStatusId = `${ACTOR1_ID}/statuses/account-private-follower-read`
    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR1_ID,
      text: 'Account private follower read',
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })

    const response = await GET(createRequest('?limit=40'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toContain(privateStatusId)
  })

  it('applies account visibility filtering before limiting results', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor3.email }
    })

    const now = Date.now()
    const publicStatusId = `${ACTOR5_ID}/statuses/account-visible-before-limit`
    const privateStatusId = `${ACTOR5_ID}/statuses/account-hidden-before-limit`
    await database.createNote({
      id: publicStatusId,
      url: publicStatusId,
      actorId: ACTOR5_ID,
      text: 'Account visible before limit',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR5_ID,
      text: 'Account hidden before limit',
      to: [`${ACTOR5_ID}/followers`],
      cc: [],
      createdAt: now + 1
    })

    const response = await GET(createRequest('?limit=1'), {
      params: Promise.resolve({ id: urlToId(ACTOR5_ID) })
    })

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toEqual([publicStatusId])
    expect(uris).not.toContain(privateStatusId)
  })

  it('continues scanning when a public announce wraps a non-public original', async () => {
    const actorId = await createLocalActor('scan')
    const now = Date.now()
    const publicStatusId = `${actorId}/statuses/account-public-after-unreadable-announce`
    const privateOriginalStatusId = `${ACTOR2_ID}/statuses/account-private-original-for-announce`
    const unreadableAnnounceId = `${actorId}/statuses/account-unreadable-announce`

    await database.createNote({
      id: publicStatusId,
      url: publicStatusId,
      actorId,
      text: 'Account public after unreadable announce',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createNote({
      id: privateOriginalStatusId,
      url: privateOriginalStatusId,
      actorId: ACTOR2_ID,
      text: 'Private original for unreadable announce',
      to: [`${ACTOR2_ID}/followers`],
      cc: [],
      createdAt: now + 1
    })
    await database.createAnnounce({
      id: unreadableAnnounceId,
      actorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: privateOriginalStatusId,
      createdAt: now + 2
    })

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(actorId)}/statuses?limit=1`
      ),
      {
        params: Promise.resolve({ id: urlToId(actorId) })
      }
    )

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toEqual([publicStatusId])
    expect(uris).not.toContain(unreadableAnnounceId)
  })

  it('caps scanning when batches contain no readable statuses', async () => {
    const now = Date.now() + 20_000
    const privateOriginal = {
      id: `${ACTOR2_ID}/statuses/account-private-original-scan-cap`,
      url: `${ACTOR2_ID}/statuses/account-private-original-scan-cap`,
      actorId: ACTOR2_ID,
      actor: null,
      type: StatusType.enum.Note,
      to: [`${ACTOR2_ID}/followers`],
      cc: [],
      edits: [],
      isLocalActor: true,
      createdAt: now,
      updatedAt: now,
      text: 'Private original for scan cap',
      summary: '',
      reply: '',
      replies: [],
      actorAnnounceStatusId: null,
      isActorLiked: false,
      isActorBookmarked: false,
      totalLikes: 0,
      totalShares: 0,
      attachments: [],
      tags: []
    } as Status
    const unreadableAnnounce = {
      id: `${ACTOR1_ID}/statuses/account-unreadable-announce-scan-cap`,
      actorId: ACTOR1_ID,
      actor: null,
      type: StatusType.enum.Announce,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      edits: [],
      isLocalActor: true,
      createdAt: now + 1,
      updatedAt: now + 1,
      originalStatus: privateOriginal
    } as Status
    const getActorStatuses = vi
      .spyOn(database, 'getActorStatuses')
      .mockResolvedValue([unreadableAnnounce])

    try {
      const response = await GET(createRequest('?limit=1'), {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual([])
      expect(getActorStatuses).toHaveBeenCalledTimes(10)
    } finally {
      getActorStatuses.mockRestore()
    }
  })

  it('returns bad request for invalid query params', async () => {
    const response = await GET(createRequest('?only_media=maybe'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(400)
  })

  it.each([
    // limit=0 clamps up to the minimum (1); the rest clamp down to the cap (40).
    ['?limit=0', 1],
    ['?limit=41', 40],
    ['?limit=100&pinned=true', 40]
  ])(
    'clamps out-of-range %s instead of rejecting it',
    async (query, expectedLimit) => {
      const getActorStatusesSpy = vi.spyOn(database, 'getActorStatuses')

      const response = await GET(createRequest(query), {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      })

      expect(response.status).toBe(200)
      // The clamped limit is what reaches the DB layer.
      expect(getActorStatusesSpy).toHaveBeenCalledWith(
        expect.objectContaining({ limit: expectedLimit })
      )

      getActorStatusesSpy.mockRestore()
    }
  )

  it('allows OAuth tokens with read:statuses to read private owner statuses', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'read:statuses'
    })

    const privateStatusId = `${ACTOR1_ID}/statuses/account-private-read-statuses-token`
    await database.createNote({
      id: privateStatusId,
      url: privateStatusId,
      actorId: ACTOR1_ID,
      text: 'Account private read:statuses token read',
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })

    const response = await GET(
      createRequest('?limit=40', {
        headers: { Authorization: 'Bearer read-statuses-token' }
      }),
      { params: Promise.resolve({ id: urlToId(ACTOR1_ID) }) }
    )

    expect(response.status).toBe(200)

    const data = (await response.json()) as Array<{ uri: string }>
    expect(data.map((status) => status.uri)).toContain(privateStatusId)
  })

  it('filters account statuses to media posts before limiting', async () => {
    const now = Date.now() + 30_000
    const mediaStatusId = `${ACTOR1_ID}/statuses/account-only-media`
    const textStatusId = `${ACTOR1_ID}/statuses/account-only-media-text`

    await database.createNote({
      id: mediaStatusId,
      url: mediaStatusId,
      actorId: ACTOR1_ID,
      text: 'Account media status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createAttachment({
      actorId: ACTOR1_ID,
      statusId: mediaStatusId,
      mediaType: 'image/png',
      url: 'https://llun.test/media/account-only-media.png'
    })
    await database.createNote({
      id: textStatusId,
      url: textStatusId,
      actorId: ACTOR1_ID,
      text: 'Account text status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 1
    })

    const response = await GET(createRequest('?only_media=true&limit=1'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(200)
    const data = (await response.json()) as Array<{ uri: string }>

    expect(data.map((status) => status.uri)).toEqual([mediaStatusId])
  })

  it('excludes replies to other and missing accounts but keeps self-replies', async () => {
    const now = Date.now() + 40_000
    const parentStatusId = `${ACTOR1_ID}/statuses/account-reply-parent`
    const selfReplyStatusId = `${ACTOR1_ID}/statuses/account-self-reply`
    const otherParentStatusId = `${ACTOR2_ID}/statuses/account-other-reply-parent`
    const otherReplyStatusId = `${ACTOR1_ID}/statuses/account-other-reply`
    const missingReplyStatusId = `${ACTOR1_ID}/statuses/account-missing-reply`

    await database.createNote({
      id: parentStatusId,
      url: parentStatusId,
      actorId: ACTOR1_ID,
      text: 'Account reply parent',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createNote({
      id: selfReplyStatusId,
      url: selfReplyStatusId,
      actorId: ACTOR1_ID,
      text: 'Account self reply',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      reply: parentStatusId,
      createdAt: now + 1
    })
    await database.createNote({
      id: otherParentStatusId,
      url: otherParentStatusId,
      actorId: ACTOR2_ID,
      text: 'Account other reply parent',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 2
    })
    await database.createNote({
      id: otherReplyStatusId,
      url: otherReplyStatusId,
      actorId: ACTOR1_ID,
      text: 'Account other reply',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      reply: otherParentStatusId,
      createdAt: now + 3
    })
    await database.createNote({
      id: missingReplyStatusId,
      url: missingReplyStatusId,
      actorId: ACTOR1_ID,
      text: 'Account missing reply',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      reply: `${ACTOR2_ID}/statuses/missing-account-reply-parent`,
      createdAt: now + 4
    })

    const response = await GET(
      createRequest('?exclude_replies=true&limit=40'),
      {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      }
    )

    expect(response.status).toBe(200)
    const data = (await response.json()) as Array<{ uri: string }>
    const uris = data.map((status) => status.uri)

    expect(uris).toContain(parentStatusId)
    expect(uris).toContain(selfReplyStatusId)
    expect(uris).not.toContain(otherReplyStatusId)
    expect(uris).not.toContain(missingReplyStatusId)
  })

  it('excludes reblogs from account statuses', async () => {
    const actorId = await createLocalActor('noreblog')
    const now = Date.now()
    const originalStatusId = `${ACTOR2_ID}/statuses/account-exclude-reblog-original`
    const announceStatusId = `${actorId}/statuses/account-exclude-reblog-announce`
    const noteStatusId = `${actorId}/statuses/account-exclude-reblog-note`

    await database.createNote({
      id: originalStatusId,
      url: originalStatusId,
      actorId: ACTOR2_ID,
      text: 'Account exclude reblog original',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createNote({
      id: noteStatusId,
      url: noteStatusId,
      actorId,
      text: 'Account exclude reblog note',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 1
    })
    await database.createAnnounce({
      id: announceStatusId,
      actorId,
      originalStatusId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 2
    })

    const response = await GET(
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(actorId)}/statuses?exclude_reblogs=true&limit=1`
      ),
      {
        params: Promise.resolve({ id: urlToId(actorId) })
      }
    )

    expect(response.status).toBe(200)
    const data = (await response.json()) as Array<{ uri: string }>

    expect(data.map((status) => status.uri)).toEqual([noteStatusId])
  })

  it('filters account statuses by normalized hashtag', async () => {
    const now = Date.now() + 60_000
    const taggedStatusId = `${ACTOR1_ID}/statuses/account-tagged-running`
    const untaggedStatusId = `${ACTOR1_ID}/statuses/account-tagged-cycling`

    await database.createNote({
      id: taggedStatusId,
      url: taggedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account tagged #Running status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createTag({
      statusId: taggedStatusId,
      name: '#Running',
      value: 'https://llun.test/tags/running',
      type: 'hashtag'
    })
    await database.createNote({
      id: untaggedStatusId,
      url: untaggedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account tagged #Cycling status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 1
    })
    await database.createTag({
      statusId: untaggedStatusId,
      name: '#Cycling',
      value: 'https://llun.test/tags/cycling',
      type: 'hashtag'
    })

    const response = await GET(createRequest('?tagged=running&limit=1'), {
      params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
    })

    expect(response.status).toBe(200)
    const data = (await response.json()) as Array<{ uri: string }>

    expect(data.map((status) => status.uri)).toEqual([taggedStatusId])
  })

  it('returns only pinned account statuses with pinned serialization context', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })

    const now = Date.now() + 70_000
    const pinnedStatusId = `${ACTOR1_ID}/statuses/account-pinned-status`
    const unpinnedStatusId = `${ACTOR1_ID}/statuses/account-unpinned-status`
    const getPinnedStatusIds = vi.spyOn(database, 'getPinnedStatusIds')

    await database.createNote({
      id: pinnedStatusId,
      url: pinnedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account pinned status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })
    await database.createNote({
      id: unpinnedStatusId,
      url: unpinnedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account unpinned status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now + 1
    })

    try {
      const pinResponse = await pinStatus(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(pinnedStatusId)}/pin`,
          {
            method: 'POST',
            headers: { Origin: 'https://llun.test' }
          }
        ),
        { params: Promise.resolve({ id: urlToId(pinnedStatusId) }) }
      )

      expect(pinResponse.status).toBe(200)
      await expect(pinResponse.json()).resolves.toMatchObject({
        id: await statusPublicId(database, pinnedStatusId),
        pinned: true
      })
      getPinnedStatusIds.mockClear()

      const response = await GET(createRequest('?pinned=true&limit=40'), {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      })

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{
        uri: string
        pinned?: boolean
      }>

      expect(data.map((status) => status.uri)).toEqual([pinnedStatusId])
      expect(data[0]?.pinned).toBe(true)
      expect(data.map((status) => status.uri)).not.toContain(unpinnedStatusId)
      expect(getPinnedStatusIds).not.toHaveBeenCalled()
    } finally {
      getPinnedStatusIds.mockRestore()
      await database.unpinStatus({
        actorId: ACTOR1_ID,
        statusId: pinnedStatusId
      })
    }
  })

  it('does not expose profile owner pin state as viewer pin state', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })

    const now = Date.now() + 75_000
    const pinnedStatusId = `${ACTOR1_ID}/statuses/account-pinned-other-viewer`
    await database.createNote({
      id: pinnedStatusId,
      url: pinnedStatusId,
      actorId: ACTOR1_ID,
      text: 'Account pinned status viewed by another actor',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: now
    })

    try {
      const pinResponse = await pinStatus(
        new NextRequest(
          `https://llun.test/api/v1/statuses/${urlToId(pinnedStatusId)}/pin`,
          {
            method: 'POST',
            headers: { Origin: 'https://llun.test' }
          }
        ),
        { params: Promise.resolve({ id: urlToId(pinnedStatusId) }) }
      )
      expect(pinResponse.status).toBe(200)

      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor2.email }
      })

      const response = await GET(createRequest('?pinned=true&limit=40'), {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      })

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{
        uri: string
        pinned?: boolean
      }>

      const returnedStatus = data.find(
        (status) => status.uri === pinnedStatusId
      )
      expect(returnedStatus).toBeDefined()
      expect(returnedStatus).not.toHaveProperty('pinned')
    } finally {
      await database.unpinStatus({
        actorId: ACTOR1_ID,
        statusId: pinnedStatusId
      })
    }
  })

  describe('remote actor live outbox fallback', () => {
    const buildRemoteStatus = (statusId: string): Status =>
      ({
        id: statusId,
        url: statusId,
        actorId: EXTERNAL_ACTOR1,
        actor: null,
        type: StatusType.enum.Note,
        text: 'Live remote status',
        summary: null,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        edits: [],
        reply: '',
        replies: [],
        actorAnnounceStatusId: null,
        isActorLiked: false,
        isActorBookmarked: false,
        isLocalActor: false,
        totalLikes: 0,
        totalShares: 0,
        attachments: [],
        tags: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      }) as Status

    const createRemoteRequest = (query = '') =>
      new NextRequest(
        `https://llun.test/api/v1/accounts/${urlToId(EXTERNAL_ACTOR1)}/statuses${query}`
      )

    it('serves live outbox statuses without pagination links when the local store is empty', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const remoteActorId = 'https://llun.dev/users/empty-outbox'
      await database.createActor({
        actorId: remoteActorId,
        username: 'empty-outbox',
        domain: 'llun.dev',
        followersUrl: `${remoteActorId}/followers`,
        inboxUrl: `${remoteActorId}/inbox`,
        sharedInboxUrl: `${remoteActorId}/inbox`,
        publicKey: 'publicKey',
        createdAt: Date.now()
      })
      const liveStatusId = `${remoteActorId}/statuses/live-1`
      mockGetRemoteActorStatuses.mockResolvedValue([
        buildRemoteStatus(liveStatusId)
      ])

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(remoteActorId)}/statuses?exclude_replies=true`
        ),
        { params: Promise.resolve({ id: urlToId(remoteActorId) }) }
      )

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      expect(data.map((status) => status.uri)).toEqual([liveStatusId])
      // Remote ids can't page the local store, so a live page must not
      // advertise cursors.
      expect(response.headers.get('Link')).toBeNull()
      expect(mockGetRemoteActorStatuses).toHaveBeenCalledWith({
        database,
        actorId: remoteActorId,
        currentActor: expect.objectContaining({ id: ACTOR1_ID }),
        limit: 20,
        excludeReplies: true,
        excludeReblogs: false,
        onlyMedia: false
      })
    })

    it('merges live statuses with locally-stored ones, preferring the local copy on id collisions', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const now = Date.now() + 100_000
      const localOnlyStatusId = `${EXTERNAL_ACTOR1}/statuses/merge-local-only`
      const sharedStatusId = `${EXTERNAL_ACTOR1}/statuses/merge-shared`
      const liveOnlyStatusId = `${EXTERNAL_ACTOR1}/statuses/merge-live-only`

      // A followers-only post that only exists locally must survive the live
      // page (the remote outbox never exposes it). seedDatabase already made
      // actor1 an accepted follower of EXTERNAL_ACTOR1, so it is readable.
      await database.createNote({
        id: localOnlyStatusId,
        url: localOnlyStatusId,
        actorId: EXTERNAL_ACTOR1,
        text: 'Followers-only local post',
        to: [`${EXTERNAL_ACTOR1}/followers`],
        cc: [],
        createdAt: now
      })
      await database.createNote({
        id: sharedStatusId,
        url: sharedStatusId,
        actorId: EXTERNAL_ACTOR1,
        text: 'Shared post (local copy)',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        createdAt: now + 1
      })

      mockGetRemoteActorStatuses.mockResolvedValue([
        {
          ...buildRemoteStatus(sharedStatusId),
          text: 'Shared post (live copy)',
          createdAt: now + 1,
          updatedAt: now + 1
        },
        {
          ...buildRemoteStatus(liveOnlyStatusId),
          createdAt: now + 2,
          updatedAt: now + 2
        }
      ] as Status[])

      const response = await GET(createRemoteRequest(), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{
        uri: string
        text: string | null
      }>
      const uris = data.map((status) => status.uri)
      expect(uris).toContain(liveOnlyStatusId)
      expect(uris).toContain(sharedStatusId)
      expect(uris).toContain(localOnlyStatusId)
      // No duplicate for the shared id, and the local copy wins.
      expect(uris.filter((uri) => uri === sharedStatusId)).toHaveLength(1)
      expect(
        data.find((status) => status.uri === sharedStatusId)?.text
      ).toContain('local copy')
    })

    it('keeps every local status on a live page instead of slicing it away', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const remoteActorId = 'https://llun.dev/users/topup'
      await database.createActor({
        actorId: remoteActorId,
        username: 'topup',
        domain: 'llun.dev',
        followersUrl: `${remoteActorId}/followers`,
        inboxUrl: `${remoteActorId}/inbox`,
        sharedInboxUrl: `${remoteActorId}/inbox`,
        publicKey: 'publicKey',
        createdAt: Date.now()
      })
      const now = Date.now() + 110_000
      const oldLocalStatusId = `${remoteActorId}/statuses/topup-local-old`
      await database.createNote({
        id: oldLocalStatusId,
        url: oldLocalStatusId,
        actorId: remoteActorId,
        text: 'Old local post',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        createdAt: now - 10_000
      })
      // Two live posts newer than the local one: with limit=2 a plain
      // sort+slice would push the local post off the (link-less) page.
      mockGetRemoteActorStatuses.mockResolvedValue([
        {
          ...buildRemoteStatus(`${remoteActorId}/statuses/live-new-1`),
          actorId: remoteActorId,
          createdAt: now + 2,
          updatedAt: now + 2
        },
        {
          ...buildRemoteStatus(`${remoteActorId}/statuses/live-new-2`),
          actorId: remoteActorId,
          createdAt: now + 1,
          updatedAt: now + 1
        }
      ] as Status[])

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(remoteActorId)}/statuses?limit=2`
        ),
        { params: Promise.resolve({ id: urlToId(remoteActorId) }) }
      )

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      const uris = data.map((status) => status.uri)
      expect(uris).toHaveLength(2)
      expect(uris).toContain(oldLocalStatusId)
      expect(uris).toContain(`${remoteActorId}/statuses/live-new-1`)
    })

    it('treats an empty cursor param as no cursor instead of rejecting it', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })

      const response = await GET(createRemoteRequest('?max_id=&limit=1'), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })

      expect(response.status).toBe(200)
    })

    it('falls back to locally-stored statuses when the live fetch returns nothing', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const localStatusId = `${EXTERNAL_ACTOR1}/statuses/local-fallback`
      await database.createNote({
        id: localStatusId,
        url: localStatusId,
        actorId: EXTERNAL_ACTOR1,
        text: 'Local remote-actor status',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const response = await GET(createRemoteRequest(), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      expect(data.map((status) => status.uri)).toContain(localStatusId)
      expect(mockGetRemoteActorStatuses).toHaveBeenCalled()
    })

    it('serves a Bluesky account its stored posts without a live fetch', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const did = `did:plc:${'s'.repeat(24)}`
      const blueskyId = (await database.upsertBlueskyActor({
        did,
        handle: 'statuses.bsky.social'
      })) as string
      const { statusId } = (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/one`,
        cid: 'cid-one',
        did,
        rkey: 'one',
        actorId: blueskyId,
        text: '<p>Stored Bluesky post</p>',
        createdAt: Date.now(),
        attachments: []
      }))!

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(blueskyId)}/statuses`
        ),
        { params: Promise.resolve({ id: urlToId(blueskyId) }) }
      )

      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      expect(data.map((status) => status.uri)).toEqual([statusId])
      expect(getPublicAuthorFeed).not.toHaveBeenCalled()
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })

    it('loads the Bluesky author feed for a freshly resolved account when the viewer has a linked Bluesky account', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: `did:plc:${'v'.repeat(24)}`,
        handle: 'viewer.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false
      })
      const did = `did:plc:${'n'.repeat(24)}`
      const blueskyId = (await database.upsertBlueskyActor({
        did,
        handle: 'fresh.bsky.social'
      })) as string
      vi.mocked(getPublicAuthorFeed).mockResolvedValueOnce({
        feed: [
          {
            post: {
              uri: `at://${did}/app.bsky.feed.post/loaded1`,
              cid: 'cid-loaded1',
              author: {
                did,
                handle: 'fresh.bsky.social',
                displayName: 'Fresh Sky'
              },
              record: {
                $type: 'app.bsky.feed.post',
                text: 'Loaded from AppView',
                createdAt: '2026-06-01T12:00:00.000Z'
              }
            }
          }
        ]
      })

      try {
        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(blueskyId)}/statuses`
          ),
          { params: Promise.resolve({ id: urlToId(blueskyId) }) }
        )

        expect(response.status).toBe(200)
        const data = (await response.json()) as Array<{
          uri: string
          content: string
        }>
        expect(data.map((status) => status.uri)).toEqual([
          blueskyPostId(did, 'loaded1')
        ])
        expect(data[0].content).toContain('Loaded from AppView')
        expect(getPublicAuthorFeed).toHaveBeenCalledWith(
          did,
          expect.objectContaining({ limit: expect.any(Number) })
        )
        expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
      } finally {
        await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
      }
    })

    it('falls back to stored posts when loading the Bluesky author feed fails', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: `did:plc:${'w'.repeat(24)}`,
        handle: 'viewer2.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false
      })
      const did = `did:plc:${'e'.repeat(24)}`
      const blueskyId = (await database.upsertBlueskyActor({
        did,
        handle: 'failing.bsky.social'
      })) as string
      const { statusId } = (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/kept1`,
        cid: 'cid-kept1',
        did,
        rkey: 'kept1',
        actorId: blueskyId,
        text: '<p>Already stored</p>',
        createdAt: Date.now(),
        attachments: []
      }))!
      vi.mocked(getPublicAuthorFeed).mockRejectedValueOnce(
        new Error('AppView unavailable')
      )

      try {
        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(blueskyId)}/statuses`
          ),
          { params: Promise.resolve({ id: urlToId(blueskyId) }) }
        )

        expect(response.status).toBe(200)
        const data = (await response.json()) as Array<{ uri: string }>
        expect(data.map((status) => status.uri)).toEqual([statusId])
      } finally {
        await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
      }
    })

    it('does not call the Bluesky AppView when server federation policy blocks bsky.app', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: `did:plc:${'p'.repeat(24)}`,
        handle: 'policyviewer.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false
      })
      const did = `did:plc:${'x'.repeat(24)}`
      const blueskyId = (await database.upsertBlueskyActor({
        did,
        handle: 'blockedpolicy.bsky.social'
      })) as string
      const block = await database.createDomainBlock({
        domain: 'bsky.app',
        severity: 'suspend'
      })

      try {
        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(blueskyId)}/statuses`
          ),
          { params: Promise.resolve({ id: urlToId(blueskyId) }) }
        )

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual([])
        expect(getPublicAuthorFeed).not.toHaveBeenCalled()
      } finally {
        await database.deleteDomainBlock(block.id)
        await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
      }
    })

    it('serves stored posts without calling AppView when the viewer is over the per-viewer author-feed budget', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      await database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: `did:plc:${'b'.repeat(24)}`,
        handle: 'budgetviewer.bsky.social',
        pdsUrl: 'https://bsky.social',
        authType: 'oauth',
        domainHandle: false
      })
      const targetDid = `did:plc:${'z'.repeat(24)}`
      const targetActorId = (await database.upsertBlueskyActor({
        did: targetDid,
        handle: 'overbudget.bsky.social'
      })) as string
      const { statusId } = (await database.upsertBlueskyPost({
        uri: `at://${targetDid}/app.bsky.feed.post/stored1`,
        cid: 'cid-stored1',
        did: targetDid,
        rkey: 'stored1',
        actorId: targetActorId,
        text: '<p>Stored before budget exhausted</p>',
        createdAt: Date.now(),
        attachments: []
      }))!
      vi.mocked(getPublicAuthorFeed).mockResolvedValue({ feed: [] })

      try {
        // Exhaust ACTOR1's 30-author budget on distinct Bluesky accounts.
        for (let i = 0; i < 30; i += 1) {
          const did = `did:plc:${i.toString(2).padStart(8, '0').replace(/0/g, 'a').replace(/1/g, 'b').padEnd(24, 'k')}`
          const id = (await database.upsertBlueskyActor({
            did,
            handle: `u${i}.bsky.social`
          })) as string
          const res = await GET(
            new NextRequest(
              `https://llun.test/api/v1/accounts/${urlToId(id)}/statuses`
            ),
            { params: Promise.resolve({ id: urlToId(id) }) }
          )
          expect(res.status).toBe(200)
        }
        vi.mocked(getPublicAuthorFeed).mockClear()

        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(targetActorId)}/statuses`
          ),
          { params: Promise.resolve({ id: urlToId(targetActorId) }) }
        )

        expect(response.status).toBe(200)
        const data = (await response.json()) as Array<{ uri: string }>
        expect(data.map((status) => status.uri)).toEqual([statusId])
        expect(getPublicAuthorFeed).not.toHaveBeenCalled()
      } finally {
        await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
      }
    })

    // An account-owned Bluesky actor answers exactly as an unowned one: 404
    // signed out, its stored posts and no live fetch signed in.
    it('serves an account-owned Bluesky account as any Bluesky account', async () => {
      const owner = await database.getActorFromId({ id: ACTOR1_ID })
      const owned = await storeOwnedBlueskyActor(database, db, {
        key: 'statusesowned',
        accountId: owner!.account!.id
      })
      const get = () =>
        GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(owned.actorId)}/statuses`
          ),
          { params: Promise.resolve({ id: urlToId(owned.actorId) }) }
        )

      mockGetServerSession.mockResolvedValue(null)
      expect((await get()).status).toBe(404)

      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const response = await get()
      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      expect(data.map((status) => status.uri)).toEqual([owned.statusId])
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })

    it('does not serve a Bluesky account to a signed-out viewer', async () => {
      const did = `did:plc:${'a'.repeat(24)}`
      const blueskyId = (await database.upsertBlueskyActor({
        did,
        handle: 'anonymous.bsky.social'
      })) as string
      await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/one`,
        cid: 'cid-anon',
        did,
        rkey: 'one',
        actorId: blueskyId,
        text: '<p>Stored Bluesky post</p>',
        createdAt: Date.now(),
        attachments: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(blueskyId)}/statuses`
        ),
        { params: Promise.resolve({ id: urlToId(blueskyId) }) }
      )

      expect(response.status).toBe(404)
    })

    it('does not fetch remote statuses for anonymous viewers', async () => {
      const response = await GET(createRemoteRequest(), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })

      expect(response.status).toBe(200)
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })

    it.each([
      { description: 'pagination requests', query: '?max_id=some-id' },
      { description: 'pinned requests', query: '?pinned=true' },
      { description: 'tagged requests', query: '?tagged=running' }
    ])('does not fetch remote statuses for $description', async ({ query }) => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })

      const response = await GET(createRemoteRequest(query), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })

      expect(response.status).toBe(200)
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })

    it('does not fetch remote statuses for local actors', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })

      const response = await GET(createRequest(), {
        params: Promise.resolve({ id: urlToId(ACTOR1_ID) })
      })

      expect(response.status).toBe(200)
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })
  })

  describe('only_fitness', () => {
    let actorId: string
    const statusIdFor = (name: string) => `${actorId}/statuses/${name}`

    beforeAll(async () => {
      actorId = await createLocalActor('fitness')
      await database.createFollow({
        actorId: ACTOR2_ID,
        targetActorId: actorId,
        status: FollowStatus.enum.Accepted,
        inbox: `${ACTOR2_ID}/inbox`,
        sharedInbox: `https://${TEST_DOMAIN}/inbox`
      })
      const now = Date.now()
      const followersUrl = `${actorId}/followers`
      const posts: Array<[string, string[], 'completed' | 'failed' | null]> = [
        ['old-run', [ACTIVITY_STREAM_PUBLIC], 'completed'],
        ['text', [ACTIVITY_STREAM_PUBLIC], null],
        ['followers-run', [followersUrl], 'completed'],
        ['private-run', [actorId], 'completed'],
        ['failed-run', [ACTIVITY_STREAM_PUBLIC], 'failed'],
        ['new-run', [ACTIVITY_STREAM_PUBLIC], 'completed'],
        ['newer-text', [ACTIVITY_STREAM_PUBLIC], null]
      ]
      for (const [index, [name, to, fitness]] of posts.entries()) {
        await database.createNote({
          id: statusIdFor(name),
          url: statusIdFor(name),
          actorId,
          text: name,
          to,
          cc: [],
          createdAt: now + index
        })
        if (!fitness) continue
        const file = await database.createFitnessFile({
          actorId,
          statusId: statusIdFor(name),
          path: `fitness/${name}.fit`,
          fileName: `${name}.fit`,
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 256
        })
        await database.updateFitnessFileProcessingStatus(file!.id, fitness)
      }
    })

    const getNames = async (query: string) => {
      const response = await GET(createRequest(query), {
        params: Promise.resolve({ id: urlToId(actorId) })
      })
      expect(response.status).toBe(200)
      const data = (await response.json()) as Array<{ uri: string }>
      return {
        names: data.map(({ uri }) => uri.split('/').at(-1)),
        link: response.headers.get('Link') ?? ''
      }
    }

    it('gives each viewer the activities the profile shows them', async () => {
      mockGetServerSession.mockResolvedValue(null)
      expect((await getNames('?only_fitness=true')).names).toEqual([
        'new-run',
        'old-run'
      ])

      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor2.email }
      })
      expect((await getNames('?only_fitness=true')).names).toEqual([
        'new-run',
        'followers-run',
        'old-run'
      ])

      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor3.email }
      })
      expect((await getNames('?only_fitness=true')).names).toEqual([
        'new-run',
        'old-run'
      ])
    })

    it('counts the limit over activities only and pages with it', async () => {
      mockGetServerSession.mockResolvedValue(null)
      const first = await getNames('?only_fitness=true&limit=1')
      expect(first.names).toEqual(['new-run'])
      expect(first.link).toContain('only_fitness=true')
      const second = await getNames(
        `?only_fitness=true&limit=1&max_id=${encodeURIComponent(urlToId(statusIdFor('new-run')))}`
      )
      expect(second.names).toEqual(['old-run'])
    })

    it('never reads the live posts of an account from another server', async () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      mockGetRemoteActorStatuses.mockClear()
      const response = await GET(createRequest('?only_fitness=true'), {
        params: Promise.resolve({ id: urlToId(EXTERNAL_ACTOR1) })
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([])
      expect(mockGetRemoteActorStatuses).not.toHaveBeenCalled()
    })
  })

  it('preserves compatible filter params in pagination links', async () => {
    const now = Date.now() + 80_000
    const olderStatusId = `${ACTOR4_ID}/statuses/account-link-older`
    const newerStatusId = `${ACTOR4_ID}/statuses/account-link-newer`

    for (const [statusId, createdAt] of [
      [olderStatusId, now],
      [newerStatusId, now + 1]
    ] as const) {
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR4_ID,
        text: 'Account pagination link #linktag',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        createdAt
      })
      await database.createAttachment({
        actorId: ACTOR4_ID,
        statusId,
        mediaType: 'image/png',
        url: `${statusId}/image.png`
      })
      await database.createTag({
        statusId,
        name: '#linktag',
        value: 'https://llun.test/tags/linktag',
        type: 'hashtag'
      })
    }

    const response = await GET(
      createRequest(
        '?limit=1&only_media=true&exclude_reblogs=true&tagged=linktag'
      ),
      { params: Promise.resolve({ id: urlToId(ACTOR4_ID) }) }
    )

    expect(response.status).toBe(200)
    const link = response.headers.get('Link') ?? ''

    expect(link).toContain('only_media=true')
    expect(link).toContain('exclude_reblogs=true')
    expect(link).toContain('tagged=linktag')
    expect(link).toContain('max_id=')
    expect(link).toContain('min_id=')
  })

  describe('activities_next format', () => {
    const getPage = async (actorId: string, query: string) => {
      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(actorId)}/statuses?format=activities_next&${query}`
        ),
        { params: Promise.resolve({ id: urlToId(actorId) }) }
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('Link')).toBeNull()
      return (await response.json()) as {
        statuses: Status[]
        nextMaxStatusId: string | null
        repliesTabStatusIds: string[]
        context?: TimelineContext
      }
    }

    it('says which statuses open the Replies tab, only in the app format', async () => {
      const actorId = await createLocalActor('formattabs')
      const now = Date.now()
      const othersPostId = `${ACTOR2_ID}/statuses/format-tabs-others-post`
      const topId = `${actorId}/statuses/format-tabs-top`
      const selfReplyId = `${actorId}/statuses/format-tabs-self-reply`
      const toOtherId = `${actorId}/statuses/format-tabs-to-other`
      const underOtherId = `${actorId}/statuses/format-tabs-under-other`
      await database.createNote({
        id: othersPostId,
        url: othersPostId,
        actorId: ACTOR2_ID,
        text: 'Someone else',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        createdAt: now - 10
      })
      for (const [statusId, reply, createdAt] of [
        [topId, undefined, now - 4],
        [selfReplyId, topId, now - 3],
        [toOtherId, othersPostId, now - 2],
        [underOtherId, toOtherId, now - 1]
      ] as const) {
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId,
          text: 'Format tabs',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply,
          createdAt
        })
      }

      const page = await getPage(actorId, 'limit=10')
      expect(page.statuses.map((status) => status.id)).toEqual([
        underOtherId,
        toOtherId,
        selfReplyId,
        topId
      ])
      // The self-reply under the top-level post stays on Posts; the reply to
      // someone else and the self-reply under it open Replies.
      expect(page.repliesTabStatusIds).toEqual([underOtherId, toOtherId])

      const mastodonResponse = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${urlToId(actorId)}/statuses?limit=10`
        ),
        { params: Promise.resolve({ id: urlToId(actorId) }) }
      )
      const mastodonStatuses = (await mastodonResponse.json()) as Record<
        string,
        unknown
      >[]
      expect(mastodonStatuses.map((status) => status.uri)).toEqual([
        underOtherId,
        toOtherId,
        selfReplyId,
        topId
      ])
      for (const status of mastodonStatuses) {
        expect(status).not.toHaveProperty('repliesTabStatusIds')
      }
    })

    it('classifies no statuses for a remote actor', async () => {
      const remoteActorId = 'https://remote-tabs.test/users/remote'
      await database.createActor({
        actorId: remoteActorId,
        username: 'remote',
        domain: 'remote-tabs.test',
        followersUrl: `${remoteActorId}/followers`,
        inboxUrl: `${remoteActorId}/inbox`,
        sharedInboxUrl: 'https://remote-tabs.test/inbox',
        publicKey: 'publicKey',
        createdAt: Date.now()
      })
      const replyId = `${remoteActorId}/statuses/reply-to-other`
      await database.createNote({
        id: replyId,
        url: replyId,
        actorId: remoteActorId,
        text: 'A stored remote reply',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        reply: `${ACTOR2_ID}/statuses/remote-tabs-parent`
      })
      const classify = vi.spyOn(database, 'getRepliesTabStatusIds')

      try {
        const page = await getPage(remoteActorId, 'limit=10')

        expect(page.statuses.map((status) => status.id)).toEqual([replyId])
        // A remote profile has no Replies tab; its data is never walked, and
        // it gets no parent previews.
        expect(page.repliesTabStatusIds).toEqual([])
        expect(page).not.toHaveProperty('context')
        expect(classify).not.toHaveBeenCalled()
      } finally {
        classify.mockRestore()
      }
    })

    describe('parent previews', () => {
      // A local profile owner's public replies to a public and to a
      // followers-only post by another local actor, whom actor 3 follows.
      const seedReplies = async () => {
        const ownerId = await createLocalActor('ctxowner')
        const parentAuthorId = await createLocalActor('ctxparent')
        await database.createFollow({
          actorId: ACTOR3_ID,
          targetActorId: parentAuthorId,
          inbox: `${parentAuthorId}/inbox`,
          sharedInbox: `https://${TEST_DOMAIN}/inbox`,
          status: FollowStatus.enum.Accepted
        })
        const now = Date.now()
        const publicParentId = `${parentAuthorId}/statuses/ctx-public`
        const privateParentId = `${parentAuthorId}/statuses/ctx-followers`
        await database.createNote({
          id: publicParentId,
          url: publicParentId,
          actorId: parentAuthorId,
          text: 'Public parent',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          createdAt: now - 10
        })
        await database.createNote({
          id: privateParentId,
          url: privateParentId,
          actorId: parentAuthorId,
          text: 'Followers-only parent',
          to: [`${parentAuthorId}/followers`],
          cc: [],
          createdAt: now - 9
        })
        const replyIds = [publicParentId, privateParentId].map(
          (parentId, index) => ({
            id: `${ownerId}/statuses/ctx-reply-${index}`,
            parentId,
            createdAt: now - index
          })
        )
        for (const { id, parentId, createdAt } of replyIds) {
          await database.createNote({
            id,
            url: id,
            actorId: ownerId,
            text: 'A reply',
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            reply: parentId,
            createdAt
          })
        }
        return { ownerId, publicParentId, privateParentId }
      }
      // The previewed parents; each is also keyed under its aliases.
      const previewedIds = (context: TimelineContext | undefined) =>
        [
          ...new Set(
            Object.values(context?.ancestorsById ?? {}).map(
              (preview) => preview.id
            )
          )
        ].sort()

      it('previews only publicly readable parents to a signed-out visitor', async () => {
        const { ownerId, publicParentId, privateParentId } = await seedReplies()

        const page = await getPage(ownerId, 'limit=10')

        expect(previewedIds(page.context)).toEqual([publicParentId])
        expect(page.context?.ancestorsById[publicParentId]).toMatchObject({
          text: 'Public parent'
        })
        expect(JSON.stringify(page)).not.toContain('Followers-only parent')
        expect(page.context?.ancestorsById).not.toHaveProperty(privateParentId)
      })

      it('previews a followers-only parent to a follower of its author', async () => {
        const { ownerId, publicParentId, privateParentId } = await seedReplies()
        mockGetServerSession.mockResolvedValue({
          user: { email: seedActor3.email }
        })

        const page = await getPage(ownerId, 'limit=10')

        expect(previewedIds(page.context)).toEqual(
          [privateParentId, publicParentId].sort()
        )
      })

      it('keeps previews out of the Mastodon response', async () => {
        const { ownerId } = await seedReplies()

        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/${urlToId(ownerId)}/statuses?limit=10`
          ),
          { params: Promise.resolve({ id: urlToId(ownerId) }) }
        )
        const body = (await response.json()) as Record<string, unknown>[]

        // Still a bare array of Mastodon statuses; the reply edge is the only
        // trace of the parent, as before.
        expect(Array.isArray(body)).toBe(true)
        expect(body).toHaveLength(2)
        for (const status of body) {
          expect(status).not.toHaveProperty('context')
        }
        expect(JSON.stringify(body)).not.toContain('Public parent')
        for (const status of body) {
          expect(status.in_reply_to_id).toEqual(expect.any(String))
        }
      })
    })

    describe("the viewer's audience decides the tab", () => {
      let ownerCount = 0
      // A local account (so the owner can sign in), followed by actor 2.
      // Actor 3 does not follow it.
      const createOwner = async () => {
        ownerCount += 1
        const username = `tabsowner${ownerCount}`
        const email = `${username}@${TEST_DOMAIN}`
        await database.createAccount({
          email,
          username,
          passwordHash: 'password-hash',
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${username}`,
          publicKey: `publicKey-${username}`
        })
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await database.createFollow({
          actorId: ACTOR2_ID,
          targetActorId: actorId,
          inbox: `${ACTOR2_ID}/inbox`,
          sharedInbox: `https://${TEST_DOMAIN}/inbox`,
          status: FollowStatus.enum.Accepted
        })
        return { actorId, email }
      }

      // A public reply to someone else, a self-reply under it addressed to
      // `middleTo`, and a public self-reply leaf under that.
      const seedChain = async (actorId: string, middleTo: string[]) => {
        const now = Date.now()
        const toOtherId = `${actorId}/statuses/to-other`
        const middleId = `${actorId}/statuses/middle`
        const leafId = `${actorId}/statuses/leaf`
        for (const [statusId, reply, to, createdAt] of [
          [
            toOtherId,
            `${ACTOR2_ID}/statuses/tabs-audience-parent`,
            [ACTIVITY_STREAM_PUBLIC],
            now - 3
          ],
          [middleId, toOtherId, middleTo, now - 2],
          [leafId, middleId, [ACTIVITY_STREAM_PUBLIC], now - 1]
        ] as const) {
          await database.createNote({
            id: statusId,
            url: statusId,
            actorId,
            text: 'Audience chain',
            to: [...to],
            cc: [],
            reply,
            createdAt
          })
        }
        return leafId
      }

      const leafOnRepliesFor = async (
        actorId: string,
        leafId: string,
        email: string | null
      ) => {
        mockGetServerSession.mockResolvedValue(
          email ? { user: { email } } : null
        )
        const page = await getPage(actorId, 'limit=10')
        expect(page.statuses.map((status) => status.id)).toContain(leafId)
        return page.repliesTabStatusIds.includes(leafId)
      }

      it.each([
        { description: 'the owner', viewer: 'owner', onReplies: true },
        { description: 'a follower', viewer: 'follower', onReplies: true },
        {
          description: 'a signed-in non-follower',
          viewer: 'stranger',
          onReplies: false
        },
        { description: 'a signed-out visitor', viewer: null, onReplies: false }
      ])(
        'walks a followers-only ancestor only for $description',
        async ({ viewer, onReplies }) => {
          const { actorId, email } = await createOwner()
          const leafId = await seedChain(actorId, [`${actorId}/followers`])
          const emails: Record<string, string> = {
            owner: email,
            follower: seedActor2.email,
            stranger: seedActor3.email
          }

          expect(
            await leafOnRepliesFor(
              actorId,
              leafId,
              viewer ? emails[viewer] : null
            )
          ).toBe(onReplies)
        }
      )

      it.each([
        {
          description: 'the viewer it is addressed to',
          email: seedActor3.email,
          onReplies: true
        },
        {
          description: 'a follower it is not addressed to',
          email: seedActor2.email,
          onReplies: false
        }
      ])(
        'walks a direct ancestor only for $description',
        async ({ email, onReplies }) => {
          const { actorId } = await createOwner()
          const leafId = await seedChain(actorId, [ACTOR3_ID])

          expect(await leafOnRepliesFor(actorId, leafId, email)).toBe(onReplies)
        }
      )
    })

    it('serves the app status shape with the next max_id cursor in the body', async () => {
      const actorId = await createLocalActor('format')
      const now = Date.now()
      const statusIds = [0, 1, 2].map(
        (index) => `${actorId}/statuses/format-page-${index}`
      )
      for (const [index, statusId] of statusIds.entries()) {
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId,
          text: `Format page ${index}`,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          createdAt: now - index
        })
      }

      const firstPage = await getPage(actorId, 'limit=2')
      expect(firstPage.statuses.map((status) => status.id)).toEqual(
        statusIds.slice(0, 2)
      )
      expect(firstPage.statuses[0]).toMatchObject({
        actorId,
        type: StatusType.enum.Note,
        text: 'Format page 0'
      })
      expect(firstPage.nextMaxStatusId).toBe(statusIds[1])

      // The cursor goes back as it came: the raw status id.
      const secondPage = await getPage(
        actorId,
        `limit=2&max_id=${encodeURIComponent(firstPage.nextMaxStatusId as string)}`
      )
      expect(secondPage.statuses.map((status) => status.id)).toEqual([
        statusIds[2]
      ])
      expect(secondPage.nextMaxStatusId).toBeNull()
    })

    it('ends the cursor at the last served status when the scan found more than a page', async () => {
      const actorId = await createLocalActor('formatscan')
      const now = Date.now()
      const newestId = `${actorId}/statuses/format-scan-newest`
      const privateOriginalId = `${ACTOR2_ID}/statuses/format-scan-private-original`
      const unreadableAnnounceId = `${actorId}/statuses/format-scan-announce`
      const middleId = `${actorId}/statuses/format-scan-middle`
      const oldestId = `${actorId}/statuses/format-scan-oldest`

      await database.createNote({
        id: privateOriginalId,
        url: privateOriginalId,
        actorId: ACTOR2_ID,
        text: 'Private original',
        to: [`${ACTOR2_ID}/followers`],
        cc: [],
        createdAt: now - 10
      })
      for (const [statusId, createdAt] of [
        [newestId, now],
        [middleId, now - 2],
        [oldestId, now - 3]
      ] as const) {
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId,
          text: 'Format scan',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          createdAt
        })
      }
      await database.createAnnounce({
        id: unreadableAnnounceId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatusId: privateOriginalId,
        createdAt: now - 1
      })

      // The first batch keeps one readable status, the second two more; the
      // page holds two, so the third must start the next page, not be skipped.
      const firstPage = await getPage(actorId, 'limit=2')
      expect(firstPage.statuses.map((status) => status.id)).toEqual([
        newestId,
        middleId
      ])
      expect(firstPage.nextMaxStatusId).toBe(middleId)

      const secondPage = await getPage(
        actorId,
        `limit=2&max_id=${encodeURIComponent(middleId)}`
      )
      expect(secondPage.statuses.map((status) => status.id)).toEqual([oldestId])
      expect(secondPage.nextMaxStatusId).toBeNull()
    })
  })

  it('pages past an encoded max_id cursor instead of repeating the first page', async () => {
    const now = Date.now() + 90_000
    const olderStatusId = `${ACTOR4_ID}/statuses/account-cursor-older`
    const newerStatusId = `${ACTOR4_ID}/statuses/account-cursor-newer`

    for (const [statusId, createdAt] of [
      [olderStatusId, now],
      [newerStatusId, now + 1]
    ] as const) {
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR4_ID,
        text: 'Account cursor paging',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        createdAt
      })
    }

    const firstPage = await GET(createRequest('?limit=1'), {
      params: Promise.resolve({ id: urlToId(ACTOR4_ID) })
    })
    expect(firstPage.status).toBe(200)
    const firstData = (await firstPage.json()) as Array<{ uri: string }>
    expect(firstData.map((status) => status.uri)).toEqual([newerStatusId])

    // Clients echo the opaque encoded id from the response/Link header.
    const secondPage = await GET(
      createRequest(`?limit=1&max_id=${urlToId(newerStatusId)}`),
      { params: Promise.resolve({ id: urlToId(ACTOR4_ID) }) }
    )
    expect(secondPage.status).toBe(200)
    const secondData = (await secondPage.json()) as Array<{ uri: string }>
    expect(secondData.map((status) => status.uri)).toEqual([olderStatusId])
  })

  it.each([
    { description: 'legacy colon form', accountId: urlToId(ACTOR1_ID) },
    { description: 'raw uri', accountId: ACTOR1_ID }
  ])(
    'emits a Link header that routes back to this endpoint for a $description id',
    async ({ accountId }) => {
      await database.createNote({
        id: `${ACTOR1_ID}/statuses/link-roundtrip-${encodeURIComponent(accountId)}`,
        url: `${ACTOR1_ID}/statuses/link-roundtrip`,
        actorId: ACTOR1_ID,
        text: 'Link round trip',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const response = await GET(
        new NextRequest(
          `https://llun.test/api/v1/accounts/${encodeURIComponent(accountId)}/statuses?limit=1`
        ),
        { params: Promise.resolve({ id: accountId }) }
      )
      expect(response.status).toBe(200)

      const nextUrl = (response.headers.get('Link') ?? '').match(
        /<([^>]+)>; rel="next"/
      )?.[1]
      expect(nextUrl).toBeString()

      const parsed = new URL(nextUrl as string)
      expect(parsed.host).toBe('llun.test')
      // Four fixed segments plus the id and the sub-resource: an unencoded raw
      // URI id would split into extra path segments and stop routing here.
      const segments = parsed.pathname.split('/').slice(1)
      expect(segments).toHaveLength(5)
      expect(segments[4]).toBe('statuses')
      expect(decodeURIComponent(segments[3])).toBe(accountId)
    }
  )
})
