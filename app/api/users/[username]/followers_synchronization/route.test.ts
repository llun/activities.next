import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { FEDERATION_SIGNING_ACTOR_USERNAME } from '@/lib/services/federation/instanceActor'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import { FollowStatus } from '@/lib/types/domain/follow'

import { GET } from './route'

const LOCAL_ACTOR = ACTOR1_ID
const A_FOLLOWER_1 = 'https://a.test/users/one'
const A_FOLLOWER_2 = 'https://a.test/users/two'
const A_REQUESTED = 'https://a.test/users/pending'
const B_FOLLOWER = 'https://b.test/users/one'

const testDb = createTestDatabase()

const mockCanFederateWithDomain = vi.fn()
const mockGetSenderPublicKeyDetails = vi.fn()

vi.mock('@/lib/database', () => ({
  getDatabase: () => testDb.database
}))

vi.mock('@/lib/services/federation/domainPolicy', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/services/federation/domainPolicy')
  >()),
  canFederateWithDomain: (...params: unknown[]) =>
    mockCanFederateWithDomain(...params)
}))

vi.mock('@/lib/services/guards/getSenderPublicKey', () => ({
  getSenderPublicKeyDetails: (...params: unknown[]) =>
    mockGetSenderPublicKeyDetails(...params),
  refreshSenderPublicKeyDetails: vi.fn().mockResolvedValue(null),
  persistRefreshedSenderPublicKey: vi.fn()
}))

vi.mock('@/lib/utils/signature', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils/signature')>()),
  verify: vi.fn().mockResolvedValue(true)
}))

vi.mock('@/lib/config', async () => {
  const { TEST_DOMAIN } =
    await vi.importActual<typeof import('@/lib/stub/const')>('@/lib/stub/const')
  const { MOCK_SECRET_PHASES } =
    await vi.importActual<typeof import('@/lib/stub/actor')>('@/lib/stub/actor')
  return {
    getConfig: () => ({
      host: TEST_DOMAIN,
      trustedHosts: ['llun.test'],
      secretPhase: MOCK_SECRET_PHASES
    })
  }
})

const signedGet = (keyId?: string, host = 'llun.test') =>
  new NextRequest(`https://${host}/api/users/test1/followers_synchronization`, {
    headers: {
      accept: 'application/activity+json',
      host,
      date: new Date().toUTCString(),
      ...(keyId
        ? {
            signature: `keyId="${keyId}",algorithm="rsa-sha256",headers="(request-target) host date",signature="c2ln"`
          }
        : null)
    }
  })

const paramsFor = (username: string) => ({
  params: Promise.resolve({ username })
})
const params = paramsFor(seedActor1.username)

describe('GET /api/users/[username]/followers_synchronization', () => {
  beforeAll(async () => {
    await testDb.prepare()
    await testDb.database.migrate()
    await seedDatabase(testDb.database)
    for (const [actorId, status] of [
      [A_FOLLOWER_1, FollowStatus.enum.Accepted],
      [A_FOLLOWER_2, FollowStatus.enum.Accepted],
      [A_REQUESTED, FollowStatus.enum.Requested],
      [B_FOLLOWER, FollowStatus.enum.Accepted]
    ] as const) {
      await testDb.database.createFollow({
        actorId,
        targetActorId: LOCAL_ACTOR,
        status,
        inbox: `${actorId}/inbox`,
        sharedInbox: `${actorId}/inbox`
      })
    }
  })

  afterAll(async () => {
    await testDb.database.destroy()
  })

  beforeEach(() => {
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockGetSenderPublicKeyDetails.mockResolvedValue({
      owner: 'https://a.test/actor',
      publicKey: 'public-key'
    })
  })

  it("lists only the accepted followers on the signer's own host", async () => {
    const response = await GET(
      signedGet('https://a.test/actor#main-key'),
      params
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/activity+json'
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${LOCAL_ACTOR}/followers_synchronization`,
      type: 'OrderedCollection',
      totalItems: 2,
      orderedItems: [A_FOLLOWER_1, A_FOLLOWER_2]
    })
  })

  it("reads only the requester host's followers from the database", async () => {
    const getAcceptedFollowerIds = vi.spyOn(
      testDb.database,
      'getAcceptedFollowerIds'
    )

    const response = await GET(
      signedGet('https://a.test/actor#main-key'),
      params
    )

    expect(response.status).toBe(200)
    expect(getAcceptedFollowerIds).toHaveBeenCalledTimes(1)
    expect(getAcceptedFollowerIds).toHaveBeenCalledWith({
      targetActorId: LOCAL_ACTOR,
      actorHost: 'a.test'
    })
    // The other host's follower never leaves the database.
    expect((await getAcceptedFollowerIds.mock.results[0].value).sort()).toEqual(
      [A_FOLLOWER_1, A_FOLLOWER_2]
    )
    getAcceptedFollowerIds.mockRestore()
  })

  it('answers an empty collection to a host with no followers', async () => {
    mockGetSenderPublicKeyDetails.mockResolvedValue({
      owner: 'https://c.test/actor',
      publicKey: 'public-key'
    })

    const response = await GET(
      signedGet('https://c.test/actor#main-key'),
      params
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      totalItems: 0,
      orderedItems: []
    })
  })

  it('refuses an unsigned request with 401', async () => {
    const response = await GET(signedGet(), params)

    expect(response.status).toBe(401)
  })

  it('refuses a blocked domain with 403', async () => {
    mockCanFederateWithDomain.mockResolvedValue(false)

    const response = await GET(
      signedGet('https://a.test/actor#main-key'),
      params
    )

    expect(response.status).toBe(403)
  })

  it('answers 404 for a username that is not a local account', async () => {
    const response = await GET(
      signedGet('https://a.test/actor#main-key'),
      paramsFor('nobody')
    )

    expect(response.status).toBe(404)
  })

  it('answers 410 for a suspended local account', async () => {
    await testDb.database.setActorSuspended({
      actorId: ACTOR2_ID,
      suspended: true
    })

    const response = await GET(
      signedGet('https://a.test/actor#main-key'),
      paramsFor(seedActor2.username)
    )

    expect(response.status).toBe(410)
    await testDb.database.setActorSuspended({
      actorId: ACTOR2_ID,
      suspended: false
    })
  })

  it('answers 404 for the federation signing actor', async () => {
    await testDb.database.getFederationSigningActor()

    const response = await GET(
      signedGet('https://a.test/actor#main-key', TEST_DOMAIN),
      paramsFor(FEDERATION_SIGNING_ACTOR_USERNAME)
    )

    expect(response.status).toBe(404)
  })
})
