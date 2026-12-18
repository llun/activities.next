import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { SYNCHRONIZE_FOLLOWERS_JOB_NAME } from '@/lib/jobs/names'
import { computeFollowersDigest } from '@/lib/services/federation/followersSync/digest'
import {
  FOLLOWERS_SYNC_WINDOW_MS,
  getFollowersSyncJobId,
  maybeQueueFollowersSync,
  resetFollowersSyncThrottle,
  scheduleFollowersSync
} from '@/lib/services/federation/followersSync/inbound'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import type { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'
import { logger } from '@/lib/utils/logger'

const SENDER = 'https://remote.test/users/bob'
const FOLLOWERS = `${SENDER}/followers`
const SYNC_URL = `${SENDER}/followers_synchronization`
const SIGNER_ORIGIN = 'https://llun.test'
const CAROL = 'https://remote.test/users/carol'

const mockPublish = vi.fn()
const { afterCallbacks } = vi.hoisted(() => ({
  afterCallbacks: [] as Array<() => unknown>
}))

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (callback: () => unknown) => {
    afterCallbacks.push(callback)
  }
}))

vi.mock('@/lib/services/federation/getFederationSigningActor', () => ({
  getFederationSigningActor: vi.fn(
    async () =>
      ({
        id: `${SIGNER_ORIGIN}/users/__instance__`,
        privateKey: 'signer-key'
      }) as unknown as Actor
  )
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({
    runsInline: false,
    dropsDelayedJobs: false,
    publish: (...params: unknown[]) => mockPublish(...params),
    handle: vi.fn()
  })
}))

const header = (
  digest: string,
  { collectionId = FOLLOWERS, url = SYNC_URL } = {}
) => `collectionId="${collectionId}", url="${url}", digest="${digest}"`

const { database, prepare } = createTestDatabase()

const run = (
  headerValue: string,
  {
    sender = SENDER,
    requestOrigin = SIGNER_ORIGIN,
    now = Date.now()
  }: { sender?: string; requestOrigin?: string; now?: number } = {}
) =>
  maybeQueueFollowersSync({
    database,
    verifiedSenderActorId: sender,
    header: headerValue,
    requestOrigin,
    now
  })

describe('maybeQueueFollowersSync', () => {
  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    await database.createActor({
      actorId: SENDER,
      username: 'bob',
      domain: 'remote.test',
      inboxUrl: `${SENDER}/inbox`,
      sharedInboxUrl: 'https://remote.test/inbox',
      followersUrl: FOLLOWERS,
      publicKey: 'public-key',
      createdAt: Date.now()
    })
    await database.createActor({
      actorId: CAROL,
      username: 'carol',
      domain: 'remote.test',
      inboxUrl: `${CAROL}/inbox`,
      sharedInboxUrl: 'https://remote.test/inbox',
      followersUrl: `${CAROL}/followers`,
      publicKey: 'public-key',
      createdAt: Date.now()
    })
    for (const actorId of [ACTOR1_ID, ACTOR2_ID]) {
      await database.createFollow({
        actorId,
        targetActorId: SENDER,
        status: FollowStatus.enum.Accepted,
        inbox: 'https://remote.test/inbox',
        sharedInbox: 'https://remote.test/inbox'
      })
    }
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    mockPublish.mockReset().mockResolvedValue(undefined)
    resetFollowersSyncThrottle()
    afterCallbacks.length = 0
  })

  it('queues a synchronization when the digest differs from ours', async () => {
    const now = Date.now()
    const digest = computeFollowersDigest([ACTOR2_ID])

    expect(await run(header(digest), { now })).toBe('queued')

    expect(mockPublish).toHaveBeenCalledWith({
      id: getFollowersSyncJobId(SENDER, now),
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: { actorId: SENDER, url: SYNC_URL, digest }
    })
  })

  it('queues one synchronization per sender in a window', async () => {
    const now = Date.now()
    const digest = computeFollowersDigest([])

    expect(await run(header(digest), { now })).toBe('queued')
    expect(await run(header(digest), { now: now + 1000 })).toBe('throttled')
    expect(
      await run(header(digest), { now: now + FOLLOWERS_SYNC_WINDOW_MS })
    ).toBe('queued')
    expect(mockPublish).toHaveBeenCalledTimes(2)
  })

  it('lets only one of many concurrent deliveries queue a synchronization', async () => {
    const now = Date.now()
    const digest = computeFollowersDigest([])

    const decisions = await Promise.all(
      Array.from({ length: 20 }, () => run(header(digest), { now }))
    )

    expect(decisions.filter((decision) => decision === 'queued')).toHaveLength(
      1
    )
    expect(
      decisions.filter((decision) => decision === 'throttled')
    ).toHaveLength(19)
    expect(mockPublish).toHaveBeenCalledTimes(1)
  })

  it('releases the claim when the publish fails', async () => {
    const now = Date.now()
    const digest = computeFollowersDigest([])
    mockPublish.mockRejectedValueOnce(new Error('queue down'))

    await expect(run(header(digest), { now })).rejects.toThrow('queue down')
    expect(await run(header(digest), { now })).toBe('queued')
  })

  it('queues one synchronization per sender host in a window', async () => {
    const now = Date.now()

    expect(await run(header(computeFollowersDigest([])), { now })).toBe(
      'queued'
    )
    expect(
      await run(
        header(computeFollowersDigest([]), {
          collectionId: `${CAROL}/followers`,
          url: `${CAROL}/followers_synchronization`
        }),
        { sender: CAROL, now }
      )
    ).toBe('throttled')
  })

  it('answers a throttled sender and a just-compared digest without a query', async () => {
    const now = Date.now()
    const matching = computeFollowersDigest([ACTOR1_ID, ACTOR2_ID])
    expect(await run(header(matching), { now })).toBe('digest_matches')
    expect(await run(header(computeFollowersDigest([])), { now })).toBe(
      'queued'
    )
    const getActorFromId = vi.spyOn(database, 'getActorFromId')
    const getAcceptedFollowerIds = vi.spyOn(database, 'getAcceptedFollowerIds')

    expect(await run(header(matching), { now })).toBe('digest_matches')
    expect(await run(header(computeFollowersDigest([])), { now })).toBe(
      'throttled'
    )

    expect(getActorFromId).not.toHaveBeenCalled()
    expect(getAcceptedFollowerIds).not.toHaveBeenCalled()
    getActorFromId.mockRestore()
    getAcceptedFollowerIds.mockRestore()
  })

  it('caches a matching digest under the verified id it is read with', async () => {
    // The stored row's id differs in spelling from the verified signer's.
    const verified = `${SENDER}/`
    const getActorFromIdOriginal = database.getActorFromId.bind(database)
    const getActorFromId = vi
      .spyOn(database, 'getActorFromId')
      .mockImplementation(({ id }) =>
        getActorFromIdOriginal({ id: id === verified ? SENDER : id })
      )
    const now = Date.now()
    const matching = computeFollowersDigest([ACTOR1_ID, ACTOR2_ID])
    expect(await run(header(matching), { sender: verified, now })).toBe(
      'digest_matches'
    )
    const getAcceptedFollowerIds = vi.spyOn(database, 'getAcceptedFollowerIds')

    expect(await run(header(matching), { sender: verified, now })).toBe(
      'digest_matches'
    )

    expect(getAcceptedFollowerIds).not.toHaveBeenCalled()
    getActorFromId.mockRestore()
    getAcceptedFollowerIds.mockRestore()
  })

  it('holds back a digest the sender is backed off for, but not another one', async () => {
    const now = Date.now()
    const backedOff = computeFollowersDigest([ACTOR2_ID])
    await database.setActorFollowersSyncBackoff({
      actorId: SENDER,
      digest: backedOff,
      until: now + 60_000
    })

    expect(await run(header(backedOff), { now })).toBe('backed_off')
    expect(await run(header(computeFollowersDigest([])), { now })).toBe(
      'queued'
    )
    expect(
      await run(header(backedOff), {
        now: now + 60_000 + FOLLOWERS_SYNC_WINDOW_MS
      })
    ).toBe('queued')
  })

  it.each([
    [
      'the digest matches ours',
      () => run(header(computeFollowersDigest([ACTOR1_ID, ACTOR2_ID]))),
      'digest_matches'
    ],
    [
      'collectionId is not the sender followers collection',
      () =>
        run(
          header(computeFollowersDigest([]), {
            collectionId: 'https://remote.test/users/carol/followers'
          })
        ),
      'collection_mismatch'
    ],
    [
      'url is on another origin',
      () =>
        run(
          header(computeFollowersDigest([]), {
            url: 'https://evil.test/followers_synchronization'
          })
        ),
      'url_off_origin'
    ],
    [
      'url has another scheme',
      () =>
        run(
          header(computeFollowersDigest([]), {
            url: 'http://remote.test/users/bob/followers_synchronization'
          })
        ),
      'url_off_origin'
    ],
    [
      'the request arrived on another served domain',
      () =>
        run(header(computeFollowersDigest([])), {
          requestOrigin: 'https://other.test'
        }),
      'other_served_domain'
    ],
    [
      'the header is malformed',
      () => run('collectionId=nope'),
      'invalid_header'
    ],
    [
      'the sender is local',
      () =>
        run(header(computeFollowersDigest([])), {
          sender: `https://${TEST_DOMAIN}/users/someone`
        }),
      'local_or_bluesky_sender'
    ],
    [
      'the sender is unknown',
      () =>
        run(header(computeFollowersDigest([])), {
          sender: 'https://remote.test/users/unknown'
        }),
      'unknown_sender'
    ]
  ])('queues nothing when %s', async (_name, act, decision) => {
    expect(await act()).toBe(decision)
    expect(mockPublish).not.toHaveBeenCalled()
  })
})

describe('scheduleFollowersSync', () => {
  const request = (headers: Record<string, string>) =>
    new Request('https://llun.test/inbox', { method: 'POST', headers })

  beforeEach(() => {
    afterCallbacks.length = 0
    mockPublish.mockReset().mockResolvedValue(undefined)
    resetFollowersSyncThrottle()
  })

  it('does nothing without the header', () => {
    scheduleFollowersSync(request({}), {
      database,
      verifiedSenderActorId: SENDER
    })

    expect(afterCallbacks).toHaveLength(0)
  })

  it('handles the header after the response and contains its errors', async () => {
    const errorSpy = vi.spyOn(logger, 'error')
    const failingDatabase = {
      ...database,
      getActorFromId: vi.fn().mockRejectedValue(new Error('database down'))
    }

    scheduleFollowersSync(
      request({
        'collection-synchronization': header(computeFollowersDigest([]))
      }),
      { database: failingDatabase, verifiedSenderActorId: SENDER }
    )

    expect(afterCallbacks).toHaveLength(1)
    await expect(afterCallbacks[0]()).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ message: 'database down' })
      })
    )
    expect(mockPublish).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})
