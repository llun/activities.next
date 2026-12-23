import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  getPublicAuthorFeed,
  getPublicProfiles
} from '@/lib/services/bluesky/appview'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  HOSTED_BLUESKY_OFF_STATES,
  seedMergedBlueskyProfile,
  setHostedBlueskyPds,
  storeMergedBlueskyPost,
  storeMergedPair,
  withHostedBlueskyState,
  withoutBlueskyMerge
} from '@/lib/stub/mergedBlueskyProfile'
import type { Actor } from '@/lib/types/domain/actor'

import { getProfileData } from './getProfileData'

// Never reach Bluesky from a test; a read here would be a bug.
vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  getPublicAuthorFeed: vi.fn().mockRejectedValue(new Error('no network')),
  getPublicProfiles: vi.fn().mockRejectedValue(new Error('no network'))
}))

const MINUTE = 60_000
const START = Date.UTC(2026, 10, 2, 9)

describe('getProfileData for a merged profile', () => {
  // The hosted accounts here are on a domain whose embedded PDS is on.
  let restorePds: () => void = () => undefined
  beforeAll(() => {
    restorePds = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
  })
  afterAll(() => restorePds())

  const testDb = createTestDatabase()
  const { database, db } = testDb
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  let viewer: Actor
  const ids = {} as Record<string, string>
  const handle = `@maya@${TEST_DOMAIN}`

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    await database.createAccount({
      email: `noor@${TEST_DOMAIN}`,
      username: 'noor',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-noor',
      publicKey: 'pub-noor'
    })
    viewer = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/noor`
    }))!
    // The Bluesky account's own counts, as the AppView reports them.
    await database.upsertBlueskyActor({
      did: maya.did,
      handle: maya.handle,
      followersCount: 54,
      followingCount: 12,
      postsCount: 30
    })
    ids.fediverse = `${maya.actorId}/statuses/fediverse-only`
    await database.createNote({
      id: ids.fediverse,
      url: ids.fediverse,
      actorId: maya.actorId,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: '<p>fediverse only</p>',
      createdAt: START + 3 * MINUTE
    })
    const pair = await storeMergedPair(database, {
      ...maya,
      rkey: 'pair',
      createdAt: START + 2 * MINUTE
    })
    ids.P = pair.postId
    ids.Q = pair.copyId
    ids.bluesky = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'blueskyonly',
      createdAt: START + MINUTE
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  const read = (network?: 'all' | 'activitypub' | 'bluesky') =>
    getProfileData(database, handle, true, {
      currentActor: viewer,
      visitedDomain: undefined,
      network
    })

  it('serves All by default: the pair once, both networks, the fediverse counts', async () => {
    const profile = await read()
    expect(profile?.mergedBluesky).toEqual({
      actorId: maya.blueskyActorId,
      did: maya.did,
      handle: maya.handle
    })
    expect(profile?.network).toBe('all')
    expect(profile?.statuses.map((status) => status.id)).toEqual([
      ids.fediverse,
      ids.P,
      ids.bluesky
    ])
    expect(profile?.person.id).toBe(maya.actorId)
    expect(profile?.statusesCount).toBe(2)
    expect(profile?.tabVisibility).toMatchObject({
      gallery: true,
      fitness: true
    })
  })

  it("lists both accounts' media under All, the copy once", async () => {
    const add = (actorId: string, statusId: string, name: string) =>
      database.createAttachment({
        actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: `https://cdn.example.com/${name}.jpg`,
        width: 10,
        height: 10,
        createdAt: START
      })
    await add(maya.actorId, ids.P, 'post')
    await add(maya.blueskyActorId, ids.Q, 'copy')
    await add(maya.blueskyActorId, ids.bluesky, 'bluesky')
    const all = await read('all')
    expect(all?.attachments.map((item) => item.url).sort()).toEqual([
      'https://cdn.example.com/bluesky.jpg',
      'https://cdn.example.com/post.jpg'
    ])
    const fediverse = await read('activitypub')
    expect(fediverse?.attachments.map((item) => item.url)).toEqual([
      'https://cdn.example.com/post.jpg'
    ])
    await db.deleteFrom('attachments').execute()
  })

  it('serves Fediverse as the profile was before the merge', async () => {
    const profile = await read('activitypub')
    expect(profile?.statuses.map((status) => status.id)).toEqual([
      ids.fediverse,
      ids.P
    ])
  })

  it('serves Bluesky under the profile header with the Bluesky counts and no fediverse tabs', async () => {
    const profile = await read('bluesky')
    expect(profile?.person.id).toBe(maya.actorId)
    expect(profile?.statuses.map((status) => status.id)).toEqual([
      ids.Q,
      ids.bluesky
    ])
    expect(profile?.followersCount).toBe(54)
    expect(profile?.followingCount).toBe(12)
    expect(profile?.pinnedStatuses).toEqual([])
    expect(profile?.gallerySubviews).toEqual([])
    expect(profile?.hasFitnessData).toBe(false)
    expect(profile?.tabVisibility).toEqual({
      replies: true,
      media: true,
      gallery: false,
      fitness: false
    })
  })

  it("shows a signed-out visitor an active hosted account's merge, with no Bluesky read", async () => {
    const bluesky = await getProfileData(database, handle, false, {
      currentActor: null,
      visitedDomain: undefined,
      network: 'bluesky'
    })
    expect(bluesky?.mergedBluesky?.actorId).toBe(maya.blueskyActorId)
    expect(bluesky?.network).toBe('bluesky')
    expect(bluesky?.statuses.map((status) => status.id)).toEqual([
      ids.Q,
      ids.bluesky
    ])
    const all = await getProfileData(database, handle, false, {
      currentActor: null,
      visitedDomain: undefined
    })
    expect(all?.statuses.map((status) => status.id)).toEqual([
      ids.fediverse,
      ids.P,
      ids.bluesky
    ])
    await expect(
      getProfileData(database, `@${maya.handle}@bsky.app`, false, {
        currentActor: null,
        visitedDomain: undefined
      })
    ).rejects.toMatchObject({
      digest: expect.stringContaining(`/@maya@${TEST_DOMAIN}?network=bluesky`)
    })
    expect(getPublicProfiles).not.toHaveBeenCalled()
    expect(getPublicAuthorFeed).not.toHaveBeenCalled()
  })

  it.each(HOSTED_BLUESKY_OFF_STATES)(
    'shows a signed-out visitor the profile as before the merge while %s',
    async (state) => {
      await withHostedBlueskyState(db, maya, state, async () => {
        const profile = await getProfileData(database, handle, false, {
          currentActor: null,
          visitedDomain: undefined,
          network: 'bluesky'
        })
        expect(profile?.mergedBluesky).toBeUndefined()
        expect(profile?.network).toBeUndefined()
        expect(profile?.statuses.map((status) => status.id)).toEqual([
          ids.fediverse,
          ids.P
        ])
        await expect(
          getProfileData(database, `@${maya.handle}@bsky.app`, false, {
            currentActor: null,
            visitedDomain: undefined
          })
        ).resolves.toBeNull()
      })
      expect(getPublicProfiles).not.toHaveBeenCalled()
      expect(getPublicAuthorFeed).not.toHaveBeenCalled()
    }
  )

  it('sends the merged Bluesky address to the profile Bluesky view before any read', async () => {
    await expect(
      getProfileData(database, `@${maya.handle}@bsky.app`, true, {
        currentActor: viewer,
        visitedDomain: undefined
      })
    ).rejects.toMatchObject({
      digest: expect.stringContaining(`/@maya@${TEST_DOMAIN}?network=bluesky`)
    })
    expect(getPublicProfiles).not.toHaveBeenCalled()
    expect(getPublicAuthorFeed).not.toHaveBeenCalled()
  })

  it.each([
    ['the Bluesky actor is suspended', 'actor'],
    ['the account is disabled', 'account']
  ] as const)(
    'does not send the Bluesky address to the profile when %s',
    async (_name, what) => {
      const down = (value: Date | null) =>
        what === 'actor'
          ? db
              .updateTable('actors')
              .set({ suspendedAt: value })
              .where('id', '=', maya.blueskyActorId)
              .execute()
          : db
              .updateTable('accounts')
              .set({ disabledAt: value })
              .where('id', '=', maya.accountId)
              .execute()
      await down(new Date())
      try {
        const profile = await getProfileData(
          database,
          `@${maya.handle}@bsky.app`,
          true,
          { currentActor: viewer, visitedDomain: undefined }
        )
        expect(profile?.person.id).toBe(maya.blueskyActorId)
      } finally {
        await down(null)
      }
    }
  )

  it('stops grouping and redirecting once the merge row is gone', async () => {
    await withoutBlueskyMerge(db, maya.actorId, async () => {
      const profile = await read('bluesky')
      expect(profile?.mergedBluesky).toBeUndefined()
      expect(profile?.statuses.map((status) => status.id)).toEqual([
        ids.fediverse,
        ids.P
      ])
      const bluesky = await getProfileData(
        database,
        `@${maya.handle}@bsky.app`,
        true,
        { currentActor: viewer, visitedDomain: undefined }
      )
      expect(bluesky?.person.id).toBe(maya.blueskyActorId)
    })
  })
})
