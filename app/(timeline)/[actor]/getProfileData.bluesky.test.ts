import { getActorPerson } from '@/lib/activities/getActorPerson'
import { getWebfingerSelf } from '@/lib/activities/getWebfingerSelf'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  loadBlueskyAuthorFeed,
  refreshBlueskyProfile,
  resolveBlueskyProfile
} from '@/lib/services/bluesky/profiles'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import type { Actor } from '@/lib/types/domain/actor'

import { getProfileData, getProfileIdentity } from './getProfileData'

vi.mock('@/lib/activities/getActorPerson')
vi.mock('@/lib/activities/getWebfingerSelf')
vi.mock('@/lib/services/bluesky/profiles', () => ({
  loadBlueskyAuthorFeed: vi.fn(),
  refreshBlueskyProfile: vi.fn(),
  resolveBlueskyProfile: vi.fn()
}))

const DID = `did:plc:${'r'.repeat(24)}`
const ACTOR_ID = blueskyActorId(DID)
const viewer = {
  id: 'https://local.test/users/viewer',
  username: 'viewer',
  domain: 'local.test'
} as Actor

describe('getProfileData for a Bluesky account', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.upsertBlueskyActor({
      did: DID,
      handle: 'river.bsky.social',
      name: 'River',
      summary: '<p>Hi</p>',
      followersCount: 5,
      followingCount: 2,
      postsCount: 1
    })
    await database.upsertBlueskyPost({
      uri: `at://${DID}/app.bsky.feed.post/one`,
      cid: 'cid-one',
      did: DID,
      rkey: 'one',
      actorId: ACTOR_ID,
      text: '<p>First</p>',
      createdAt: Date.now() - 1000,
      attachments: []
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the stored account and posts and never fetches ActivityPub', async () => {
    const profile = await getProfileData(
      database,
      '@river.bsky.social@bsky.app',
      true,
      { currentActor: viewer, visitedDomain: undefined }
    )

    expect(profile).toMatchObject({
      person: { id: ACTOR_ID, url: ACTOR_ID, name: 'River' },
      isInternalAccount: false,
      followersCount: 5
    })
    expect(profile?.statuses.map((status) => status.id)).toEqual([
      blueskyPostId(DID, 'one')
    ])
    expect(getActorPerson).not.toHaveBeenCalled()
    expect(getWebfingerSelf).not.toHaveBeenCalled()
  })

  it('shows a signed-out visitor nothing and contacts nobody', async () => {
    const profile = await getProfileData(
      database,
      '@river.bsky.social@bsky.app',
      false,
      { currentActor: null, visitedDomain: undefined }
    )

    // The page answers null with the redirect card to bsky.app.
    expect(profile).toBeNull()
    expect(getActorPerson).not.toHaveBeenCalled()
    expect(getWebfingerSelf).not.toHaveBeenCalled()
    expect(resolveBlueskyProfile).not.toHaveBeenCalled()
    expect(refreshBlueskyProfile).not.toHaveBeenCalled()
    expect(loadBlueskyAuthorFeed).not.toHaveBeenCalled()
  })

  it('refreshes and loads posts for a signed-in viewer', async () => {
    await getProfileData(database, '@river.bsky.social@bsky.app', true, {
      currentActor: viewer,
      visitedDomain: undefined
    })

    expect(refreshBlueskyProfile).toHaveBeenCalledWith(
      database,
      viewer,
      ACTOR_ID
    )
    expect(loadBlueskyAuthorFeed).toHaveBeenCalledWith(
      database,
      viewer,
      ACTOR_ID,
      { limit: expect.any(Number) }
    )
    expect(getActorPerson).not.toHaveBeenCalled()
  })

  it('shows the stored data when loading posts fails', async () => {
    vi.mocked(loadBlueskyAuthorFeed).mockRejectedValueOnce(new Error('down'))

    const profile = await getProfileData(
      database,
      '@river.bsky.social@bsky.app',
      true,
      { currentActor: viewer, visitedDomain: undefined }
    )

    expect(profile?.statuses).toHaveLength(1)
  })

  it('resolves an unknown handle through the viewer linked account', async () => {
    vi.mocked(resolveBlueskyProfile).mockResolvedValueOnce(null)

    const profile = await getProfileData(
      database,
      '@unknown.bsky.social@bsky.app',
      true,
      { currentActor: viewer, visitedDomain: undefined }
    )

    expect(profile).toBeNull()
    expect(resolveBlueskyProfile).toHaveBeenCalledWith(
      database,
      viewer,
      'unknown.bsky.social'
    )
    expect(getActorPerson).not.toHaveBeenCalled()
    expect(getWebfingerSelf).not.toHaveBeenCalled()
  })

  // Owner decision 3 allows signed-out visitors to see hosted Bluesky profiles
  // later, as a deliberate step; until then an account-owned Bluesky actor is
  // exactly an unowned one here, never the local-profile branch.
  describe('owned by a login account', () => {
    let owned: { actorId: string; username: string }

    beforeAll(async () => {
      await db
        .insertInto('accounts')
        .values({ id: 'acct-owner', email: 'owner@local.test' })
        .execute()
      owned = await storeOwnedBlueskyActor(database, db, {
        key: 'ownedriver',
        accountId: 'acct-owner'
      })
    })

    it('shows a signed-out visitor nothing', async () => {
      const handle = `@${owned.username}@bsky.app`
      expect(
        await getProfileData(database, handle, false, {
          currentActor: null,
          visitedDomain: undefined
        })
      ).toBeNull()
      expect(
        await getProfileIdentity(database, handle, false, {
          currentActor: null,
          visitedDomain: undefined
        })
      ).toBeNull()
      expect(refreshBlueskyProfile).not.toHaveBeenCalled()
    })

    it('takes the Bluesky branch for a signed-in viewer', async () => {
      const profile = await getProfileData(
        database,
        `@${owned.username}@bsky.app`,
        true,
        { currentActor: viewer, visitedDomain: undefined }
      )

      expect(profile).toMatchObject({
        person: { id: owned.actorId, url: owned.actorId },
        isInternalAccount: false
      })
      expect(refreshBlueskyProfile).toHaveBeenCalledWith(
        database,
        viewer,
        owned.actorId
      )
      expect(getActorPerson).not.toHaveBeenCalled()
    })
  })
})
