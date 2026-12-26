import fetchMock from 'jest-fetch-mock'

import { compactActivityPub } from '@/lib/activities/jsonld'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { mockRequests } from '@/lib/stub/activities'
import { JRD_JSON_HEADERS } from '@/lib/stub/activities'
import { MockActor } from '@/lib/stub/actor'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { MockWebfinger } from '@/lib/stub/webfinger'
import { Actor as ActivityPubActor } from '@/lib/types/activitypub'
import { getPersonFromActor } from '@/lib/utils/getPersonFromActor'

import {
  BlockedFederationDomainError,
  getPersistableProfile,
  recordActorIfNeeded
} from './utils'

const mockQueueProfileLinkVerification = vi.fn()
vi.mock('@/lib/services/profile-links/queueProfileLinkVerification', () => ({
  queueProfileLinkVerification: (...params: unknown[]) =>
    mockQueueProfileLinkVerification(...params)
}))

const mockGetActorPerson = vi.fn()
const mockGetActorCollectionCounts = vi.fn()

vi.mock('@/lib/activities/getActorPerson', () => ({
  getActorPerson: (...params: unknown[]) => mockGetActorPerson(...params)
}))

vi.mock('@/lib/activities/getActorCollectionCounts', () => ({
  getActorCollectionCounts: (...params: unknown[]) =>
    mockGetActorCollectionCounts(...params)
}))

const mockPerson = (
  actorId: string,
  overrides: Record<string, unknown> = {}
) => ({
  id: actorId,
  type: 'Person',
  preferredUsername: actorId.split('/').pop(),
  followers: `${actorId}/followers`,
  following: `${actorId}/following`,
  inbox: `${actorId}/inbox`,
  outbox: `${actorId}/outbox`,
  publicKey: {
    id: `${actorId}#main-key`,
    owner: actorId,
    publicKeyPem: 'public-key'
  },
  endpoints: {
    sharedInbox: `${new URL(actorId).origin}/inbox`
  },
  ...overrides
})

describe('recordActorIfNeeded', () => {
  const database = getTestSQLDatabase()

  beforeAll(async () => {
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // Recording a new actor asks the actor's host for its WebFinger; the stub
    // answers `acct:<name>@<host>` with a self link at `/users/<name>`.
    fetchMock.resetMocks()
    mockRequests(fetchMock)
    mockGetActorCollectionCounts.mockResolvedValue({
      followersCount: null,
      followingCount: null,
      statusesCount: null
    })
  })

  it('rejects actors from blocked domains before fetching them', async () => {
    await database.createDomainBlock({
      domain: 'blocked-record.test',
      severity: 'suspend'
    })

    await expect(
      recordActorIfNeeded({
        actorId: 'https://blocked-record.test/users/alice',
        database
      })
    ).rejects.toThrow(BlockedFederationDomainError)
  })

  it.each(['=cmd', '+1', '-x', '@x', 'a..', 'алиса', 'a'.repeat(256)])(
    'does not record a new actor whose preferredUsername is %s',
    async (preferredUsername) => {
      const actorId = 'https://remote-badname.test/users/victim'
      mockGetActorPerson.mockResolvedValue(
        mockPerson(actorId, { preferredUsername })
      )

      await expect(
        recordActorIfNeeded({ actorId, database })
      ).resolves.toBeUndefined()
      await expect(database.getActorFromId({ id: actorId })).resolves.toBeNull()
    }
  )

  it('stores a padded preferredUsername squished', async () => {
    const actorId = 'https://remote-padded.test/users/alice'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { preferredUsername: ' alice ' })
    )

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor).toMatchObject({
      username: 'alice',
      domain: 'remote-padded.test'
    })
  })

  it('persists remote profile data and collection counts when recording a new actor', async () => {
    const actorId = 'https://remote-profile.test/users/matteo'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        name: 'Matteo',
        summary: '<p>I make apps.</p>',
        manuallyApprovesFollowers: false,
        published: '2018-08-10T00:00:00Z',
        icon: { type: 'Image', url: 'https://remote-profile.test/avatar.png' },
        image: { type: 'Image', url: 'https://remote-profile.test/header.png' },
        attachment: [
          {
            type: 'PropertyValue',
            name: 'Website',
            value: 'https://example.com'
          },
          { type: 'SomethingElse', name: 'ignored' }
        ]
      })
    )
    mockGetActorCollectionCounts.mockResolvedValue({
      followersCount: 5370,
      followingCount: 519,
      statusesCount: 641
    })

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor).toMatchObject({
      id: actorId,
      name: 'Matteo',
      summary: '<p>I make apps.</p>',
      iconUrl: 'https://remote-profile.test/avatar.png',
      headerImageUrl: 'https://remote-profile.test/header.png'
    })

    const account = await database.getMastodonActorFromId({ id: actorId })
    expect(account).toMatchObject({
      display_name: 'Matteo',
      locked: false,
      followers_count: 5370,
      following_count: 519,
      statuses_count: 641,
      fields: [
        { name: 'Website', value: 'https://example.com', verified_at: null }
      ]
    })
  })

  it("stores at most Mastodon's 50 remote profile fields, each cut to 2047 characters", async () => {
    const actorId = 'https://remote-many-fields.test/users/fields'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        attachment: [
          {
            type: 'PropertyValue',
            name: 'n'.repeat(1024 * 1024),
            value: `<p>${'v'.repeat(1024 * 1024)}</p>`
          },
          ...Array.from({ length: 59 }, (_, index) => ({
            type: 'PropertyValue',
            name: `Name ${index + 1}`,
            value: `Value ${index + 1}`
          }))
        ]
      })
    )

    await recordActorIfNeeded({ actorId, database })

    const stored = await database.getActorFromId({ id: actorId })
    expect(stored?.fields).toHaveLength(50)
    expect(stored?.fields?.[0]).toEqual({
      name: 'n'.repeat(2047),
      value: `<p>${'v'.repeat(2044)}`
    })
    expect(stored?.fields?.[49]).toEqual({ name: 'Name 49', value: 'Value 49' })

    const account = await database.getMastodonActorFromId({ id: actorId })
    expect(account?.fields).toHaveLength(50)
    expect(account?.fields[0].value).toBe(`<p>${'v'.repeat(2044)}</p>`)
  })

  it('queues the profile link check for a new actor with links', async () => {
    const actorId = 'https://remote-links-new.test/users/linker'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        attachment: [
          { type: 'PropertyValue', name: 'Web', value: 'https://example.com' }
        ]
      })
    )

    await recordActorIfNeeded({ actorId, database })

    expect(mockQueueProfileLinkVerification).toHaveBeenCalledWith({
      actorId,
      before: undefined,
      after: [{ name: 'Web', value: 'https://example.com' }],
      remote: true
    })
  })

  it('hands the stored fields to the link check on a refresh', async () => {
    const actorId = 'https://remote-links-refresh.test/users/linker'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        attachment: [
          { type: 'PropertyValue', name: 'Web', value: 'https://one.example' }
        ]
      })
    )
    await recordActorIfNeeded({ actorId, database })
    mockQueueProfileLinkVerification.mockClear()

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        attachment: [
          { type: 'PropertyValue', name: 'Web', value: 'https://two.example' }
        ]
      })
    )
    await recordActorIfNeeded({ actorId, database, forceRefresh: true })

    expect(mockQueueProfileLinkVerification).toHaveBeenCalledWith({
      actorId,
      before: [{ name: 'Web', value: 'https://one.example' }],
      after: [{ name: 'Web', value: 'https://two.example' }],
      remote: true
    })
  })

  it('skips remote fetches when the stored actor is fresh and counters are synced', async () => {
    const actorId = 'https://remote-fresh.test/users/synced'
    mockGetActorPerson.mockResolvedValue(mockPerson(actorId))
    mockGetActorCollectionCounts.mockResolvedValue({
      followersCount: 10,
      followingCount: 20,
      statusesCount: 30
    })

    await recordActorIfNeeded({ actorId, database })
    mockGetActorPerson.mockClear()
    mockGetActorCollectionCounts.mockClear()

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor?.id).toBe(actorId)
    expect(mockGetActorPerson).not.toHaveBeenCalled()
    expect(mockGetActorCollectionCounts).not.toHaveBeenCalled()
  })

  it('syncs profile and counters for a fresh actor whose counters were never synced', async () => {
    const actorId = 'https://remote-unsynced.test/users/legacy'
    // A remote actor recorded before collection counts were persisted: fresh
    // updatedAt but no counter rows.
    await database.createActor({
      actorId,
      type: 'Person',
      username: 'legacy',
      domain: 'remote-unsynced.test',
      followersUrl: `${actorId}/followers`,
      inboxUrl: `${actorId}/inbox`,
      sharedInboxUrl: 'https://remote-unsynced.test/inbox',
      publicKey: 'legacy-public-key',
      createdAt: Date.now()
    })

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, {
        name: 'Legacy Actor',
        manuallyApprovesFollowers: false
      })
    )
    mockGetActorCollectionCounts.mockResolvedValue({
      followersCount: 12,
      followingCount: 34,
      statusesCount: 56
    })

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor).toMatchObject({ id: actorId, name: 'Legacy Actor' })
    await expect(
      database.getMastodonActorFromId({ id: actorId })
    ).resolves.toMatchObject({
      display_name: 'Legacy Actor',
      locked: false,
      followers_count: 12,
      following_count: 34,
      statuses_count: 56
    })
  })

  it('returns the stored actor when a counter-only sync cannot fetch the person', async () => {
    const actorId = 'https://remote-unreachable.test/users/offline'
    await database.createActor({
      actorId,
      type: 'Person',
      username: 'offline',
      domain: 'remote-unreachable.test',
      followersUrl: `${actorId}/followers`,
      inboxUrl: `${actorId}/inbox`,
      sharedInboxUrl: 'https://remote-unreachable.test/inbox',
      publicKey: 'offline-public-key',
      createdAt: Date.now()
    })
    mockGetActorPerson.mockResolvedValue(null)

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor?.id).toBe(actorId)

    // The failed sync stamps the marker, so the next call must not re-attempt
    // the remote fetch until the actor goes stale.
    mockGetActorPerson.mockClear()
    await expect(
      recordActorIfNeeded({ actorId, database })
    ).resolves.toMatchObject({ id: actorId })
    expect(mockGetActorPerson).not.toHaveBeenCalled()
  })

  it('re-fetches a fresh, synced actor when a refresh is forced', async () => {
    const actorId = 'https://remote-forced.test/users/renamed'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { name: 'Old Name' })
    )
    await recordActorIfNeeded({ actorId, database })

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { name: 'New Name', manuallyApprovesFollowers: true })
    )
    const actor = await recordActorIfNeeded({
      actorId,
      database,
      forceRefresh: true
    })

    expect(actor).toMatchObject({ id: actorId, name: 'New Name' })
    await expect(
      database.getMastodonActorFromId({ id: actorId })
    ).resolves.toMatchObject({ display_name: 'New Name', locked: true })
  })

  it('keeps the stored actor when a forced refresh cannot fetch the person', async () => {
    const actorId = 'https://remote-forced-offline.test/users/kept'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { name: 'Kept Name' })
    )
    await recordActorIfNeeded({ actorId, database })

    mockGetActorPerson.mockResolvedValue(null)
    const actor = await recordActorIfNeeded({
      actorId,
      database,
      forceRefresh: true
    })

    expect(actor).toMatchObject({ id: actorId, name: 'Kept Name' })
  })

  it('stores indexable from a remote Person and updates it on refresh', async () => {
    const indexableId = 'https://remote-indexable-on.test/users/alice'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(indexableId, { indexable: true })
    )
    const indexableActor = await recordActorIfNeeded({
      actorId: indexableId,
      database
    })
    expect(indexableActor?.indexable).toBe(true)
    await expect(
      database.getActorSettings({ actorId: indexableId })
    ).resolves.toMatchObject({ indexable: true })

    // A refresh that drops the flag opts the actor back out.
    mockGetActorPerson.mockResolvedValue(mockPerson(indexableId))
    const optedOutActor = await recordActorIfNeeded({
      actorId: indexableId,
      database,
      forceRefresh: true
    })
    expect(optedOutActor?.indexable).toBe(false)
    await expect(
      database.getActorSettings({ actorId: indexableId })
    ).resolves.toMatchObject({ indexable: false })

    // A new actor whose Person omits indexable stores false, then flips to true on refresh.
    const defaultOffId = 'https://remote-indexable-off.test/users/bob'
    mockGetActorPerson.mockResolvedValue(mockPerson(defaultOffId))
    const defaultOffActor = await recordActorIfNeeded({
      actorId: defaultOffId,
      database
    })
    expect(defaultOffActor?.indexable).toBe(false)
    await expect(
      database.getActorSettings({ actorId: defaultOffId })
    ).resolves.toMatchObject({ indexable: false })

    mockGetActorPerson.mockResolvedValue(
      mockPerson(defaultOffId, { indexable: true })
    )
    const optedInActor = await recordActorIfNeeded({
      actorId: defaultOffId,
      database,
      forceRefresh: true
    })
    expect(optedInActor?.indexable).toBe(true)
    await expect(
      database.getActorSettings({ actorId: defaultOffId })
    ).resolves.toMatchObject({ indexable: true })
  })

  it('leaves a remote account that turned discovery off out of the directory', async () => {
    const actorId = 'https://remote-discoverable.test/users/alice'
    const isListed = async () =>
      (
        await database.getLocalMastodonActors({
          localDomain: 'llun.test',
          local: false,
          limit: 200,
          offset: 0,
          order: 'new'
        })
      ).some(({ url }) => url.includes('remote-discoverable.test'))

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { discoverable: false })
    )
    const created = await recordActorIfNeeded({ actorId, database })
    expect(created).not.toBeNull()
    await expect(database.getActorSettings({ actorId })).resolves.toMatchObject(
      { discoverable: false }
    )
    await expect(isListed()).resolves.toBe(false)

    // An absent flag counts as on.
    mockGetActorPerson.mockResolvedValue(mockPerson(actorId))
    await recordActorIfNeeded({ actorId, database, forceRefresh: true })
    await expect(isListed()).resolves.toBe(true)

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { discoverable: false })
    )
    await recordActorIfNeeded({ actorId, database, forceRefresh: true })
    await expect(isListed()).resolves.toBe(false)
  })

  it('does not store a followers URL from another origin', async () => {
    const actorId = 'https://remote-followers.test/users/alice'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { followers: 'https://local.test/users/victim' })
    )

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor?.followersUrl).toBe(`${actorId}/followers`)
  })

  it('does not store a followers URL equal to the actor id', async () => {
    const actorId = 'https://remote-self-followers.test/users/alice'
    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { followers: actorId })
    )

    const actor = await recordActorIfNeeded({ actorId, database })

    expect(actor?.followersUrl).toBe(`${actorId}/followers`)
  })

  it('repairs a stored followers URL naming another account on refresh', async () => {
    const actorId = 'https://remote-followers-refresh.test/users/alice'
    mockGetActorPerson.mockResolvedValue(mockPerson(actorId))
    await recordActorIfNeeded({ actorId, database })
    // A row stored before followers URLs were validated.
    await database.updateActor({
      actorId,
      followersUrl: 'https://local.test/users/victim'
    })

    mockGetActorPerson.mockResolvedValue(
      mockPerson(actorId, { followers: 'https://local.test/users/victim' })
    )
    const actor = await recordActorIfNeeded({
      actorId,
      database,
      forceRefresh: true
    })

    expect(actor?.followersUrl).toBe(`${actorId}/followers`)
  })

  it('never fetches a Bluesky actor and returns the stored row or nothing', async () => {
    const database = {
      getActorFromId: vi.fn().mockResolvedValue(undefined)
    }
    const result = await recordActorIfNeeded({
      actorId: 'https://bsky.app/profile/did:plc:abc',
      database: database as never
    })

    expect(result).toBeUndefined()
    expect(mockGetActorPerson).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  describe('remote rename on refresh (same id, new handle)', () => {
    // Answers WebFinger for each `account` on the host its domain names, and
    // 404s everything else, so a lookup on the wrong host or handle fails.
    const serveWebfinger = (
      accounts: Record<string, { self: string; subject?: string }>
    ) => {
      fetchMock.resetMocks()
      fetchMock.mockResponse(async (req) => {
        const url = new URL(req.url)
        const account = url.searchParams.get('resource')?.replace(/^acct:/, '')
        const served = account ? accounts[account] : undefined
        if (
          url.pathname !== '/.well-known/webfinger' ||
          !account ||
          !served ||
          url.host !== account.split('@')[1]
        ) {
          return { status: 404, body: 'Not Found' }
        }
        const document = MockWebfinger({ account, userUrl: served.self })
        return {
          status: 200,
          headers: JRD_JSON_HEADERS,
          body: JSON.stringify({
            ...document,
            subject: served.subject ?? document.subject
          })
        }
      })
    }

    const askedAccounts = () =>
      fetchMock.mock.calls.map(([input]) =>
        new URL(String(input)).searchParams.get('resource')
      )

    const createStoredRemoteActor = async (
      actorId: string,
      username: string,
      domain: string,
      overrides: Record<string, unknown> = {}
    ) => {
      await database.createActor({
        actorId,
        type: 'Person',
        username,
        domain,
        followersUrl: `${actorId}/followers`,
        inboxUrl: `${actorId}/inbox`,
        sharedInboxUrl: `https://${domain}/inbox`,
        publicKey: 'public-key',
        createdAt: Date.now(),
        ...overrides
      })
      return database.getActorFromId({ id: actorId })
    }

    const renamePerson = (actorId: string, webfinger: string) =>
      mockGetActorPerson.mockResolvedValue(
        mockPerson(actorId, {
          name: 'New Name',
          preferredUsername: webfinger.split('@')[0],
          webfinger
        })
      )

    it('updates the stored row when the same-domain rename confirms', async () => {
      const actorId = 'https://remote-rename.test/users/alice'
      await createStoredRemoteActor(actorId, 'alice', 'remote-rename.test', {
        name: 'Old Name'
      })
      renamePerson(actorId, 'bob@remote-rename.test')
      serveWebfinger({ 'bob@remote-rename.test': { self: actorId } })

      const actor = await recordActorIfNeeded({
        actorId,
        database,
        forceRefresh: true
      })

      expect(actor).toMatchObject({
        id: actorId,
        username: 'bob',
        domain: 'remote-rename.test'
      })
      await expect(
        database.getActorFromId({ id: actorId })
      ).resolves.toMatchObject({
        username: 'bob',
        domain: 'remote-rename.test'
      })
      await expect(
        database.getActorFromUsername({
          username: 'alice',
          domain: 'remote-rename.test'
        })
      ).resolves.toBeNull()
    })

    it('updates the stored row onto the domain the webfinger property names', async () => {
      const actorId = 'https://old.remote-rename.test/users/alice'
      await createStoredRemoteActor(actorId, 'alice', 'old.remote-rename.test')
      renamePerson(actorId, 'bob@new.remote-rename.test')
      serveWebfinger({ 'bob@new.remote-rename.test': { self: actorId } })

      const actor = await recordActorIfNeeded({
        actorId,
        database,
        forceRefresh: true
      })

      expect(actor).toMatchObject({
        id: actorId,
        username: 'bob',
        domain: 'new.remote-rename.test'
      })
    })

    it('keeps the stored row when the claimed domain points at another actor', async () => {
      const actorId = 'https://wrong.remote-rename.test/users/alice'
      await createStoredRemoteActor(
        actorId,
        'alice',
        'wrong.remote-rename.test',
        {
          name: 'Old Name'
        }
      )
      renamePerson(actorId, 'bob@wrong-new.remote-rename.test')
      serveWebfinger({
        'bob@wrong-new.remote-rename.test': {
          self: 'https://wrong.remote-rename.test/users/mallory'
        }
      })

      const actor = await recordActorIfNeeded({
        actorId,
        database,
        forceRefresh: true
      })

      expect(actor).toMatchObject({
        username: 'alice',
        domain: 'wrong.remote-rename.test',
        name: 'Old Name'
      })
      await expect(
        database.getActorFromId({ id: actorId })
      ).resolves.toMatchObject({
        username: 'alice',
        domain: 'wrong.remote-rename.test',
        name: 'Old Name'
      })
    })

    it('keeps the stored row when the claimed domain loops back to the old handle', async () => {
      const actorId = 'https://loop.remote-rename.test/users/alice'
      await createStoredRemoteActor(actorId, 'alice', 'loop.remote-rename.test')
      renamePerson(actorId, 'bob@loop-new.remote-rename.test')
      serveWebfinger({
        'bob@loop-new.remote-rename.test': {
          self: actorId,
          subject: 'acct:alice@loop.remote-rename.test'
        }
      })

      await expect(
        recordActorIfNeeded({ actorId, database, forceRefresh: true })
      ).resolves.toMatchObject({
        username: 'alice',
        domain: 'loop.remote-rename.test'
      })
      await expect(
        database.getActorFromId({ id: actorId })
      ).resolves.toMatchObject({ username: 'alice' })
    })

    it('follows one subject hop and refuses a second', async () => {
      const actorId = 'https://hop.remote-rename.test/users/alice'
      await createStoredRemoteActor(actorId, 'alice', 'hop.remote-rename.test')
      renamePerson(actorId, 'bob@hop-new.remote-rename.test')
      serveWebfinger({
        'bob@hop-new.remote-rename.test': {
          self: actorId,
          subject: 'acct:bob@third.remote-rename.test'
        }
      })

      await expect(
        recordActorIfNeeded({ actorId, database, forceRefresh: true })
      ).resolves.toMatchObject({
        username: 'alice',
        domain: 'hop.remote-rename.test'
      })
      await expect(
        database.getActorFromId({ id: actorId })
      ).resolves.toMatchObject({ username: 'alice' })
      expect(askedAccounts()).toEqual([
        'acct:bob@hop.remote-rename.test',
        'acct:bob@hop-new.remote-rename.test'
      ])
    })

    it('displaces a stale remote row that already holds the confirmed handle', async () => {
      const actorId = 'https://move.remote-rename.test/users/alice'
      const squatterId = 'https://squat.remote-rename.test/users/ghost'
      await createStoredRemoteActor(actorId, 'alice', 'move.remote-rename.test')
      await createStoredRemoteActor(
        squatterId,
        'bob',
        'squat-domain.remote-rename.test'
      )
      renamePerson(actorId, 'bob@squat-domain.remote-rename.test')
      serveWebfinger({
        'bob@squat-domain.remote-rename.test': { self: actorId }
      })

      await expect(
        recordActorIfNeeded({ actorId, database, forceRefresh: true })
      ).resolves.toMatchObject({
        id: actorId,
        username: 'bob',
        domain: 'squat-domain.remote-rename.test'
      })

      const squatter = await database.getActorFromId({ id: squatterId })
      expect(squatter).not.toBeNull()
      expect(squatter?.username).not.toBe('bob')
    })

    it('never changes a local actor, whatever the refresh claims', async () => {
      const accountId = await database.createAccount({
        email: `local-${crypto.randomUUID()}@${TEST_DOMAIN}`,
        username: 'local',
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: 'private-key-local',
        publicKey: 'public-key-local'
      })
      const actors = await database.getActorsForAccount({ accountId })
      const localId = actors[0].id
      renamePerson(localId, 'hijacked@remote.test')
      serveWebfinger({
        'hijacked@remote.test': { self: localId }
      })

      await expect(
        recordActorIfNeeded({ actorId: localId, database, forceRefresh: true })
      ).resolves.toMatchObject({ username: 'local', domain: TEST_DOMAIN })
      await expect(
        database.getActorFromId({ id: localId })
      ).resolves.toMatchObject({ username: 'local', domain: TEST_DOMAIN })
      expect(mockGetActorPerson).not.toHaveBeenCalled()
    })
  })

  it('refreshes the persisted actor type for stale remote actors', async () => {
    const { database, db } = createTestDatabase({ backend: 'sqlite' })
    await database.migrate()

    try {
      const actorId = 'https://remote-service.test/users/service'
      const oldTime = new Date(Date.now() - 4 * 86_400_000)
      await database.createActor({
        actorId,
        type: 'Person',
        username: 'service',
        domain: 'remote-service.test',
        followersUrl: `${actorId}/followers`,
        inboxUrl: `${actorId}/inbox`,
        sharedInboxUrl: 'https://remote-service.test/inbox',
        publicKey: 'old-public-key',
        createdAt: oldTime.getTime()
      })
      await db
        .updateTable('actors')
        .set({ updatedAt: oldTime })
        .where('id', '=', actorId)
        .execute()

      mockGetActorPerson.mockResolvedValue({
        id: actorId,
        type: 'Service',
        preferredUsername: 'service',
        followers: `${actorId}/followers`,
        inbox: `${actorId}/inbox`,
        outbox: `${actorId}/outbox`,
        publicKey: {
          id: `${actorId}#main-key`,
          owner: actorId,
          publicKeyPem: 'new-public-key'
        },
        endpoints: {
          sharedInbox: 'https://remote-service.test/inbox'
        }
      })

      const actor = await recordActorIfNeeded({ actorId, database })

      expect(actor?.type).toBe('Service')
      await expect(
        database.getActorFromId({ id: actorId })
      ).resolves.toMatchObject({
        type: 'Service',
        publicKey: 'new-public-key'
      })
    } finally {
      await database.destroy()
    }
  })

  it('returns undefined when a stale refresh cannot fetch the person', async () => {
    const { database, db } = createTestDatabase({ backend: 'sqlite' })
    await database.migrate()

    try {
      const actorId = 'https://remote-stale.test/users/gone'
      const oldTime = new Date(Date.now() - 4 * 86_400_000)
      await database.createActor({
        actorId,
        type: 'Person',
        username: 'gone',
        domain: 'remote-stale.test',
        followersUrl: `${actorId}/followers`,
        inboxUrl: `${actorId}/inbox`,
        sharedInboxUrl: 'https://remote-stale.test/inbox',
        publicKey: 'stale-public-key',
        createdAt: oldTime.getTime()
      })
      await db
        .updateTable('actors')
        .set({ updatedAt: oldTime })
        .where('id', '=', actorId)
        .execute()

      mockGetActorPerson.mockResolvedValue(null)

      await expect(
        recordActorIfNeeded({ actorId, database })
      ).resolves.toBeUndefined()
    } finally {
      await database.destroy()
    }
  })

  describe('getPersistableProfile', () => {
    it('extracts custom emoji tags from person.tag', () => {
      const person = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        name: 'Alice :blobcat:',
        inbox: 'https://remote.test/users/alice/inbox',
        outbox: 'https://remote.test/users/alice/outbox',
        publicKey: {
          id: 'https://remote.test/users/alice#main-key',
          owner: 'https://remote.test/users/alice',
          publicKeyPem: 'KEY'
        },
        tag: [
          {
            type: 'Emoji' as const,
            name: ':blobcat:',
            icon: {
              type: 'Image' as const,
              url: 'https://remote.test/emojis/blobcat.png'
            },
            updated: '2023-01-01T00:00:00Z'
          }
        ]
      }
      const profile = getPersistableProfile(person as never)
      expect(profile.tags).toEqual([
        {
          type: 'emoji',
          name: ':blobcat:',
          value: 'https://remote.test/emojis/blobcat.png'
        }
      ])
    })

    it('carries movedTo and alsoKnownAs, and clears them when absent', () => {
      const base = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox'
      }
      expect(
        getPersistableProfile({
          ...base,
          movedTo: 'https://new.test/users/alice',
          alsoKnownAs: ['https://old.test/users/alice']
        } as never)
      ).toMatchObject({
        movedTo: 'https://new.test/users/alice',
        alsoKnownAs: ['https://old.test/users/alice']
      })
      expect(getPersistableProfile(base as never)).toMatchObject({
        movedTo: null,
        alsoKnownAs: []
      })
    })

    it('drops Bluesky ids and bsky.app URLs from movedTo and alsoKnownAs', () => {
      const base = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox'
      }
      const bskyDidUrl = `https://bsky.app/profile/did:plc:${'a'.repeat(24)}`
      expect(
        getPersistableProfile({
          ...base,
          movedTo: bskyDidUrl,
          alsoKnownAs: [
            bskyDidUrl,
            'https://bsky.app/profile/alice.bsky.social',
            'http://bsky.app/inbox',
            'https://BSKY.APP./profile/alice.bsky.social',
            'https://old.test/users/alice',
            'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx'
          ]
        } as never)
      ).toMatchObject({
        movedTo: null,
        alsoKnownAs: [
          'https://old.test/users/alice',
          'https://bsky.brid.gy/ap/did:plc:abcdefghijklmnopqrstuvwx'
        ]
      })

      expect(
        getPersistableProfile({
          ...base,
          movedTo: 'https://BSKY.APP/profile/alice.bsky.social'
        } as never).movedTo
      ).toBeNull()
    })

    it('keeps only URL aliases, capped at 20, and drops a non-URL movedTo', () => {
      const base = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox'
      }
      const aliases = Array.from(
        { length: 30 },
        (_, i) => `https://old.test/users/a${i}`
      )
      const profile = getPersistableProfile({
        ...base,
        alsoKnownAs: ['not a url', 'javascript:alert(1)', ...aliases]
      } as never)
      expect(profile.alsoKnownAs).toEqual(aliases.slice(0, 20))
      expect(
        ActivityPubActor.parse({
          ...base,
          outbox: `${base.id}/outbox`,
          publicKey: { id: 'k', owner: base.id, publicKeyPem: 'pem' },
          movedTo: 'garbage'
        }).movedTo
      ).toBeUndefined()
    })

    it('stores movedTo and alsoKnownAs from a compacted actor document', async () => {
      const compacted = await compactActivityPub({
        '@context': [
          'https://www.w3.org/ns/activitystreams',
          'https://w3id.org/security/v1',
          {
            movedTo: { '@id': 'as:movedTo', '@type': '@id' },
            alsoKnownAs: { '@id': 'as:alsoKnownAs', '@type': '@id' }
          }
        ],
        id: 'https://remote.test/users/alice',
        type: 'Person',
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox',
        outbox: 'https://remote.test/users/alice/outbox',
        publicKey: {
          id: 'https://remote.test/users/alice#main-key',
          owner: 'https://remote.test/users/alice',
          publicKeyPem: 'pem'
        },
        movedTo: 'https://new.test/users/alice',
        alsoKnownAs: 'https://old.test/users/alice'
      })
      const profile = getPersistableProfile(ActivityPubActor.parse(compacted))
      expect(profile.movedTo).toBe('https://new.test/users/alice')
      expect(profile.alsoKnownAs).toEqual(['https://old.test/users/alice'])
    })

    describe('single-value sets and junk survive compaction', () => {
      const id = 'https://remote.test/users/alice'
      const remote = (extra: Record<string, unknown>) => ({
        '@context': [
          'https://www.w3.org/ns/activitystreams',
          'https://w3id.org/security/v1',
          {
            toot: 'http://joinmastodon.org/ns#',
            attributionDomains: {
              '@id': 'toot:attributionDomains',
              '@type': '@id'
            },
            alsoKnownAs: { '@id': 'as:alsoKnownAs', '@type': '@id' }
          }
        ],
        id,
        type: 'Person',
        preferredUsername: 'alice',
        inbox: `${id}/inbox`,
        outbox: `${id}/outbox`,
        publicKey: { id: `${id}#main-key`, owner: id, publicKeyPem: 'pem' },
        ...extra
      })

      it('parses a Mastodon-style actor with one attribution domain', async () => {
        const compacted = await compactActivityPub(
          remote({ attributionDomains: ['blog.example.com'] })
        )
        const actor = ActivityPubActor.parse(compacted)
        expect(actor.attributionDomains).toEqual(['blog.example.com'])
      })

      it('parses our own actor document with one attribution domain', async () => {
        const person = getPersonFromActor({
          ...MockActor({}),
          attributionDomains: ['blog.example.com']
        })
        const compacted = await compactActivityPub(
          JSON.parse(JSON.stringify(person))
        )
        expect(ActivityPubActor.parse(compacted).attributionDomains).toEqual([
          'blog.example.com'
        ])
      })

      it('parses one alsoKnownAs through compaction', async () => {
        const compacted = await compactActivityPub(
          remote({ alsoKnownAs: 'https://old.test/users/alice' })
        )
        expect(ActivityPubActor.parse(compacted).alsoKnownAs).toEqual([
          'https://old.test/users/alice'
        ])
      })

      it.each([{ a: 1 }, 42, [1, { a: 1 }]])(
        'does not reject the actor over junk attributionDomains %j',
        (junk) => {
          const actor = ActivityPubActor.parse({
            ...remote({}),
            attributionDomains: junk,
            alsoKnownAs: junk
          })
          expect(actor.id).toBe(id)
        }
      )

      it('does not store a non-http movedTo', () => {
        const profile = getPersistableProfile({
          ...ActivityPubActor.parse(remote({})),
          movedTo: 'javascript:alert(1)'
        } as never)
        expect(profile.movedTo).toBeNull()
      })
    })

    it('handles single object person.tag or absent tag', () => {
      const personWithSingleTag = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox',
        tag: {
          type: 'Emoji' as const,
          name: ':blobcat:',
          icon: {
            type: 'Image' as const,
            url: 'https://remote.test/emojis/blobcat.png'
          },
          updated: '2023-01-01T00:00:00Z'
        }
      }
      expect(getPersistableProfile(personWithSingleTag as never).tags).toEqual([
        {
          type: 'emoji',
          name: ':blobcat:',
          value: 'https://remote.test/emojis/blobcat.png'
        }
      ])

      const personWithoutTag = {
        id: 'https://remote.test/users/bob',
        type: 'Person' as const,
        preferredUsername: 'bob',
        inbox: 'https://remote.test/users/bob/inbox'
      }
      expect(
        getPersistableProfile(personWithoutTag as never).tags
      ).toBeUndefined()
    })

    it('reads indexable strictly as true when present and false when absent', () => {
      const base = {
        id: 'https://remote.test/users/alice',
        type: 'Person' as const,
        preferredUsername: 'alice',
        inbox: 'https://remote.test/users/alice/inbox'
      }
      expect(
        getPersistableProfile({ ...base, indexable: true } as never).indexable
      ).toBe(true)
      expect(
        getPersistableProfile({ ...base, indexable: false } as never).indexable
      ).toBe(false)
      expect(getPersistableProfile(base as never).indexable).toBe(false)
    })
  })
})
