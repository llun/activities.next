import { unfollow } from '@/lib/activities'
import { signedActivityPubRequest } from '@/lib/activities/signedRequest'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  DELIVER_ACTIVITY_JOB_NAME,
  SYNCHRONIZE_FOLLOWERS_JOB_NAME
} from '@/lib/jobs/names'
import { synchronizeFollowersJob } from '@/lib/jobs/synchronizeFollowersJob'
import { computeFollowersDigest } from '@/lib/services/federation/followersSync/digest'
import {
  FOLLOWERS_SYNC_BACKOFF_MS,
  MAX_FOLLOWERS_SYNC_ITEMS
} from '@/lib/services/federation/followersSync/synchronize'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { ACTOR4_ID } from '@/lib/stub/seed/actor4'
import type { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'
import { logger } from '@/lib/utils/logger'

const SENDER = 'https://remote.test/users/bob'
const SENDER_INBOX = 'https://remote.test/inbox'
const SYNC_URL = `${SENDER}/followers_synchronization`
const SIGNER_ID = 'https://llun.test/users/__instance__'
// A sender whose stored inbox is on another server.
const DAVE = 'https://remote.test/users/dave'
// A sender whose shared inbox is on another server but whose own inbox is not.
const ERIN = 'https://remote.test/users/erin'

const mockPublish = vi.fn()

vi.mock('@/lib/activities', () => ({
  unfollow: vi.fn()
}))

vi.mock('@/lib/activities/signedRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/activities/signedRequest')>()),
  signedActivityPubRequest: vi.fn()
}))

vi.mock('@/lib/services/federation/getFederationSigningActor', () => ({
  getFederationSigningActor: vi.fn(
    async () =>
      ({
        id: SIGNER_ID,
        username: '__instance__',
        domain: 'llun.test',
        type: 'Service',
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

const collection = (items: unknown, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: SYNC_URL,
    type: 'OrderedCollection',
    orderedItems: items,
    ...overrides
  })

const respondWith = (
  body: string,
  {
    statusCode = 200,
    contentType = 'application/activity+json; charset=utf-8'
  } = {}
) =>
  vi.mocked(signedActivityPubRequest).mockResolvedValue({
    statusCode,
    body,
    headers: { 'content-type': contentType },
    url: SYNC_URL
  })

const runJob = (digest: string, id = 'sync-job') =>
  synchronizeFollowersJob(database, {
    id,
    name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
    data: { actorId: SENDER, url: SYNC_URL, digest }
  })

const { database, db, prepare } = createTestDatabase()

const followStatus = async (actorId: string) =>
  (
    await database.getAcceptedOrRequestedFollow({
      actorId,
      targetActorId: SENDER
    })
  )?.status ?? null

const follow = (actorId: string, status: FollowStatus) =>
  database.createFollow({
    actorId,
    targetActorId: SENDER,
    status,
    inbox: SENDER_INBOX,
    sharedInbox: SENDER_INBOX
  })

const resetFollows = async () => {
  for (const actorId of [ACTOR1_ID, ACTOR2_ID, ACTOR3_ID, ACTOR4_ID]) {
    await db
      .updateTable('follows')
      .set({ status: FollowStatus.enum.Undo })
      .where('actorId', '=', actorId)
      .where('targetActorId', 'in', [SENDER, DAVE, ERIN])
      .execute()
  }
}

describe('synchronizeFollowersJob', () => {
  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    await database.createActor({
      actorId: SENDER,
      username: 'bob',
      domain: 'remote.test',
      inboxUrl: `${SENDER}/inbox`,
      sharedInboxUrl: SENDER_INBOX,
      followersUrl: `${SENDER}/followers`,
      publicKey: 'public-key',
      createdAt: Date.now()
    })
    await database.createActor({
      actorId: DAVE,
      username: 'dave',
      domain: 'remote.test',
      inboxUrl: 'https://third-party.test/inbox',
      sharedInboxUrl: 'https://third-party.test/inbox',
      followersUrl: `${DAVE}/followers`,
      publicKey: 'public-key',
      createdAt: Date.now()
    })
    await database.createActor({
      actorId: ERIN,
      username: 'erin',
      domain: 'remote.test',
      inboxUrl: `${ERIN}/inbox`,
      sharedInboxUrl: 'https://third-party.test/inbox',
      followersUrl: `${ERIN}/followers`,
      publicKey: 'public-key',
      createdAt: Date.now()
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  const backoffOf = async (actorId = SENDER) =>
    (await database.getActorFromId({ id: actorId }))?.followersSyncBackoff

  beforeEach(async () => {
    for (const actorId of [SENDER, DAVE, ERIN]) {
      const row = await db
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .executeTakeFirstOrThrow()
      const settings =
        typeof row.settings === 'string'
          ? JSON.parse(row.settings)
          : { ...(row.settings as Record<string, unknown>) }
      delete settings.followersSyncBackoff
      await db
        .updateTable('actors')
        .set({ settings: JSON.stringify(settings) })
        .where('id', '=', actorId)
        .execute()
    }
    vi.mocked(unfollow).mockReset().mockResolvedValue(true)
    vi.mocked(signedActivityPubRequest).mockReset()
    mockPublish.mockReset().mockResolvedValue(undefined)
    await resetFollows()
  })

  it('undoes an accepted follow the sender no longer lists', async () => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    await follow(ACTOR2_ID, FollowStatus.enum.Accepted)
    respondWith(collection([ACTOR2_ID]))

    await runJob(computeFollowersDigest([ACTOR2_ID]))

    expect(signedActivityPubRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: SYNC_URL,
        actor: expect.objectContaining({ id: SIGNER_ID }),
        requestOptions: { allowCrossHostRedirects: false }
      })
    )
    expect(await followStatus(ACTOR1_ID)).toBeNull()
    expect(await followStatus(ACTOR2_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).toHaveBeenCalledTimes(1)
    expect(unfollow).toHaveBeenCalledWith(
      expect.objectContaining({ id: ACTOR1_ID }),
      expect.objectContaining({ targetActorId: SENDER }),
      expect.anything()
    )

    // Idempotent: the same answer again changes nothing more.
    await runJob(computeFollowersDigest([ACTOR2_ID]), 'sync-job-again')
    expect(unfollow).toHaveBeenCalledTimes(1)
    expect(await followStatus(ACTOR2_ID)).toBe(FollowStatus.enum.Accepted)
  })

  it('changes nothing when the fetched list does not match the header digest', async () => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    await follow(ACTOR2_ID, FollowStatus.enum.Accepted)
    // The header said both follow; the list it then served names only one.
    respondWith(collection([ACTOR2_ID]))

    await runJob(computeFollowersDigest([ACTOR1_ID, ACTOR2_ID]))

    expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
    expect(await followStatus(ACTOR2_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('accepts a follow request the sender lists as a follower', async () => {
    await follow(ACTOR3_ID, FollowStatus.enum.Requested)
    respondWith(collection([ACTOR3_ID]))

    await runJob(computeFollowersDigest([ACTOR3_ID]))

    expect(await followStatus(ACTOR3_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).not.toHaveBeenCalled()
  })

  it('queues an Undo Follow for a listed actor that does not follow the sender', async () => {
    respondWith(collection([ACTOR4_ID]))

    await runJob(computeFollowersDigest([ACTOR4_ID]))

    expect(await followStatus(ACTOR4_ID)).toBeNull()
    expect(mockPublish).toHaveBeenCalledTimes(1)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: DELIVER_ACTIVITY_JOB_NAME,
        data: expect.objectContaining({
          inbox: SENDER_INBOX,
          actorId: ACTOR4_ID,
          activity: expect.objectContaining({
            type: 'Undo',
            actor: ACTOR4_ID,
            object: expect.objectContaining({
              type: 'Follow',
              actor: ACTOR4_ID,
              object: SENDER
            })
          })
        })
      })
    )
  })

  it('ignores listed ids on other hosts and the federation signer', async () => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    const listed = [ACTOR1_ID, SIGNER_ID]
    respondWith(collection([...listed, 'https://elsewhere.test/users/x']))

    await runJob(computeFollowersDigest(listed))

    expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('keeps a follow whose id the list spells differently', async () => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    const listed = [`${ACTOR1_ID}/`]
    respondWith(collection(listed))

    await runJob(computeFollowersDigest(listed))

    expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).not.toHaveBeenCalled()
  })

  it.each([
    ['a failed fetch', () => respondWith('', { statusCode: 500 })],
    [
      'a document not labelled ActivityPub',
      () => respondWith(collection([]), { contentType: 'application/json' })
    ],
    [
      'a document with another id',
      () => respondWith(collection([], { id: `${SENDER}/followers` }))
    ],
    [
      'a document that is not a collection',
      () => respondWith(collection([], { type: 'Note' }))
    ],
    [
      'a paged collection',
      () =>
        respondWith(
          JSON.stringify({
            id: SYNC_URL,
            type: 'OrderedCollection',
            first: `${SYNC_URL}?page=1`
          })
        )
    ],
    ['a body that is not JSON', () => respondWith('{not json')],
    [
      'a collection with inline items and a first page',
      () => respondWith(collection([], { first: `${SYNC_URL}?page=1` }))
    ],
    [
      'a collection with inline items and a next page',
      () => respondWith(collection([], { next: `${SYNC_URL}?page=2` }))
    ],
    [
      'a collection with neither items nor a first page',
      () =>
        respondWith(JSON.stringify({ id: SYNC_URL, type: 'OrderedCollection' }))
    ],
    [
      'a collection with too many items',
      () =>
        respondWith(
          collection(
            Array.from(
              { length: MAX_FOLLOWERS_SYNC_ITEMS + 1 },
              (_, index) => `https://elsewhere.test/users/${index}`
            )
          )
        )
    ],
    [
      'a request that throws',
      () =>
        vi
          .mocked(signedActivityPubRequest)
          .mockRejectedValue(new Error('ECONNRESET'))
    ]
  ])('changes nothing after %s', async (_name, arrange) => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    arrange()

    // The digest of an empty list: what a removal of every follow would need.
    await runJob(computeFollowersDigest([]))

    expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
    expect(unfollow).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('refuses a sender URL on another origin without fetching', async () => {
    await synchronizeFollowersJob(database, {
      id: 'sync-off-origin',
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: {
        actorId: SENDER,
        url: 'https://evil.test/followers_synchronization',
        digest: computeFollowersDigest([])
      }
    })

    expect(signedActivityPubRequest).not.toHaveBeenCalled()
  })

  it('refuses a URL with another scheme without fetching', async () => {
    await synchronizeFollowersJob(database, {
      id: 'sync-http',
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: {
        actorId: SENDER,
        url: 'http://remote.test/users/bob/followers_synchronization',
        digest: computeFollowersDigest([])
      }
    })

    expect(signedActivityPubRequest).not.toHaveBeenCalled()
  })

  it('sends one Undo per follower and undoes every duplicate accepted row', async () => {
    await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
    await follow(ACTOR2_ID, FollowStatus.enum.Accepted)
    const now = new Date()
    await db
      .insertInto('follows')
      .values({
        id: crypto.randomUUID(),
        actorId: ACTOR1_ID,
        actorHost: 'llun.test',
        targetActorId: SENDER,
        targetActorHost: 'remote.test',
        status: FollowStatus.enum.Accepted,
        inbox: SENDER_INBOX,
        sharedInbox: SENDER_INBOX,
        createdAt: now,
        updatedAt: now
      })
      .execute()
    respondWith(collection([ACTOR2_ID]))

    await runJob(computeFollowersDigest([ACTOR2_ID]))

    expect(unfollow).toHaveBeenCalledTimes(1)
    const acceptedRows = await db
      .selectFrom('follows')
      .select('id')
      .where('actorId', '=', ACTOR1_ID)
      .where('targetActorId', '=', SENDER)
      .where('status', '=', FollowStatus.enum.Accepted)
      .execute()
    expect(acceptedRows).toEqual([])
    // Our digest now equals the header's: nothing is held back, and the same
    // answer again sends no second Undo.
    expect(await backoffOf()).toBeUndefined()
    await runJob(computeFollowersDigest([ACTOR2_ID]), 'sync-job-again')
    expect(unfollow).toHaveBeenCalledTimes(1)
  })

  describe('never drops real followers on an empty answer', () => {
    it.each([
      ['an empty list', [], []],
      [
        'a list naming only accounts on other hosts',
        ['https://elsewhere.test/users/x'],
        []
      ],
      ['an all-zero header digest over a listed follower', [ACTOR2_ID], []]
    ])(
      'changes nothing, warns and backs off after %s',
      async (_name, listed, digestIds) => {
        await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
        await follow(ACTOR2_ID, FollowStatus.enum.Accepted)
        respondWith(collection(listed))
        const warnSpy = vi.spyOn(logger, 'warn')
        const digest = computeFollowersDigest(digestIds)

        await runJob(digest)

        expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
        expect(await followStatus(ACTOR2_ID)).toBe(FollowStatus.enum.Accepted)
        expect(unfollow).not.toHaveBeenCalled()
        expect(mockPublish).not.toHaveBeenCalled()
        expect((await backoffOf())?.digest).toBe(digest)
        expect(warnSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            senderActorId: SENDER,
            acceptedFollowCount: 2
          })
        )
        warnSpy.mockRestore()
      }
    )

    it('still reconciles an empty list when none of our accounts follows the sender', async () => {
      await follow(ACTOR3_ID, FollowStatus.enum.Requested)
      respondWith(collection([]))

      await runJob(computeFollowersDigest([]))

      expect(await followStatus(ACTOR3_ID)).toBe(FollowStatus.enum.Requested)
      expect(await backoffOf()).toBeUndefined()
    })
  })

  describe('fetch answers', () => {
    it.each([
      ['a 404', { statusCode: 404 }],
      ['a 410', { statusCode: 410 }],
      ['a 200 that is not ActivityPub', { contentType: 'text/html' }]
    ])(
      'backs off after %s, which will not change by itself',
      async (_name, options) => {
        await follow(ACTOR1_ID, FollowStatus.enum.Accepted)
        respondWith(collection([]), options)
        const digest = computeFollowersDigest([ACTOR2_ID])

        await runJob(digest)

        expect(await followStatus(ACTOR1_ID)).toBe(FollowStatus.enum.Accepted)
        expect((await backoffOf())?.digest).toBe(digest)
      }
    )

    it.each([
      ['a 429', 429],
      ['a 500', 500],
      ['a 503', 503]
    ])(
      'does not back off after %s, which may pass',
      async (_name, statusCode) => {
        respondWith('', { statusCode })

        await runJob(computeFollowersDigest([ACTOR2_ID]))

        expect(await backoffOf()).toBeUndefined()
      }
    )
  })

  it("sends the Undo to the sender's own inbox when its shared inbox is elsewhere", async () => {
    vi.mocked(signedActivityPubRequest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({
        id: `${ERIN}/followers_synchronization`,
        type: 'OrderedCollection',
        orderedItems: [ACTOR4_ID]
      }),
      headers: { 'content-type': 'application/activity+json' },
      url: `${ERIN}/followers_synchronization`
    })

    await synchronizeFollowersJob(database, {
      id: 'sync-erin',
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: {
        actorId: ERIN,
        url: `${ERIN}/followers_synchronization`,
        digest: computeFollowersDigest([ACTOR4_ID])
      }
    })

    expect(mockPublish).toHaveBeenCalledTimes(1)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          inbox: `${ERIN}/inbox`,
          actorId: ACTOR4_ID
        })
      })
    )
  })

  it('looks up listed ids with one batched query, not one per id', async () => {
    const ghosts = Array.from(
      { length: 200 },
      (_, index) => `https://llun.test/users/ghost${index}`
    )
    const listed = [...ghosts, ACTOR4_ID]
    respondWith(collection(listed))
    const getLocalAccountActorIds = vi.spyOn(
      database,
      'getLocalAccountActorIds'
    )
    const getActorFromId = vi.spyOn(database, 'getActorFromId')

    await runJob(computeFollowersDigest(listed))

    expect(getLocalAccountActorIds).toHaveBeenCalledTimes(1)
    const lookedUp = getActorFromId.mock.calls.map(([params]) => params.id)
    expect(lookedUp.filter((id) => ghosts.includes(id))).toEqual([])
    expect(mockPublish).toHaveBeenCalledTimes(1)
    getLocalAccountActorIds.mockRestore()
    getActorFromId.mockRestore()
  })

  it('sends no Undo when the sender inbox is on another server', async () => {
    vi.mocked(signedActivityPubRequest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({
        id: `${DAVE}/followers_synchronization`,
        type: 'OrderedCollection',
        orderedItems: [ACTOR4_ID]
      }),
      headers: { 'content-type': 'application/activity+json' },
      url: `${DAVE}/followers_synchronization`
    })

    await synchronizeFollowersJob(database, {
      id: 'sync-dave',
      name: SYNCHRONIZE_FOLLOWERS_JOB_NAME,
      data: {
        actorId: DAVE,
        url: `${DAVE}/followers_synchronization`,
        digest: computeFollowersDigest([ACTOR4_ID])
      }
    })

    expect(mockPublish).not.toHaveBeenCalled()
  })

  describe('backoff', () => {
    it('backs off a digest whose list does not match it', async () => {
      const digest = computeFollowersDigest([ACTOR1_ID])
      respondWith(collection([ACTOR2_ID]))
      const before = Date.now()

      await runJob(digest)

      const backoff = await backoffOf()
      expect(backoff?.digest).toBe(digest)
      expect(backoff?.until).toBeGreaterThanOrEqual(
        before + FOLLOWERS_SYNC_BACKOFF_MS
      )
    })

    it('backs off when a run leaves our digest different from the header', async () => {
      // The sender still lists ACTOR4 until it applies our Undo.
      const digest = computeFollowersDigest([ACTOR4_ID])
      respondWith(collection([ACTOR4_ID]))

      await runJob(digest)

      expect(mockPublish).toHaveBeenCalledTimes(1)
      expect((await backoffOf())?.digest).toBe(digest)
    })

    it('does not back off after a run that reconciled, or a failed fetch', async () => {
      await follow(ACTOR2_ID, FollowStatus.enum.Accepted)
      respondWith(collection([ACTOR2_ID]))
      await runJob(computeFollowersDigest([ACTOR2_ID]))
      expect(await backoffOf()).toBeUndefined()

      respondWith('', { statusCode: 503 })
      await runJob(computeFollowersDigest([]), 'sync-failed')
      expect(await backoffOf()).toBeUndefined()
    })
  })
})
