import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  seedMergedBlueskyProfile,
  storeMergedBlueskyPost,
  storeMergedPair
} from '@/lib/stub/mergedBlueskyProfile'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  type ProfileStatusSource,
  getMergedBlueskyActor,
  readProfileAttachments
} from './mergedProfile'

const MINUTE = 60_000
const START = Date.UTC(2026, 10, 4, 9)

describe('merged profile reads', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  let viewer: Actor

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
  })

  afterAll(async () => {
    await database.destroy()
  })

  describe('a merge an admin took down', () => {
    const hasField = async () =>
      (
        await database.getMastodonActorsFromIds({
          ids: [maya.actorId],
          signedIn: true
        })
      )[0].fields.some((field) => field.name === 'Bluesky')

    it('shows the merge while nothing is taken down', async () => {
      expect(
        (await getMergedBlueskyActor(database, maya.actorId, viewer))?.id
      ).toBe(maya.blueskyActorId)
      expect(await hasField()).toBe(true)
    })

    it.each([
      [
        'the profile is suspended',
        () =>
          db
            .updateTable('actors')
            .set({ suspendedAt: new Date() })
            .where('id', '=', maya.actorId)
            .execute(),
        () =>
          db
            .updateTable('actors')
            .set({ suspendedAt: null })
            .where('id', '=', maya.actorId)
            .execute()
      ],
      [
        'the Bluesky actor is suspended',
        () =>
          db
            .updateTable('actors')
            .set({ suspendedAt: new Date() })
            .where('id', '=', maya.blueskyActorId)
            .execute(),
        () =>
          db
            .updateTable('actors')
            .set({ suspendedAt: null })
            .where('id', '=', maya.blueskyActorId)
            .execute()
      ],
      [
        'the account is disabled',
        () =>
          db
            .updateTable('accounts')
            .set({ disabledAt: new Date() })
            .where('id', '=', maya.accountId)
            .execute(),
        () =>
          db
            .updateTable('accounts')
            .set({ disabledAt: null })
            .where('id', '=', maya.accountId)
            .execute()
      ]
    ])(
      'hides the merge and the Bluesky field when %s',
      async (_name, down, up) => {
        await down()
        try {
          expect(
            await getMergedBlueskyActor(database, maya.actorId, viewer)
          ).toBeNull()
          expect(await hasField()).toBe(false)
        } finally {
          await up()
        }
      }
    )
  })

  describe('readProfileAttachments', () => {
    it('never serves more than the page asks for across scan batches', async () => {
      const at = (minutes: number) => START + minutes * MINUTE
      const pair = await storeMergedPair(database, {
        ...maya,
        rkey: 'pairmedia',
        createdAt: at(10)
      })
      const image = (actorId: string, statusId: string, minutes: number) =>
        database.createAttachment({
          actorId,
          statusId,
          mediaType: 'image/jpeg',
          url: `https://cdn.example.com/${minutes}-${actorId.length}.jpg`,
          width: 10,
          height: 10,
          createdAt: at(minutes)
        })
      await image(maya.actorId, pair.postId, 10)
      await image(maya.blueskyActorId, pair.copyId, 10)
      const fediverseId = `${maya.actorId}/statuses/media-five`
      await database.createNote({
        id: fediverseId,
        url: fediverseId,
        actorId: maya.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: '<p>five</p>',
        createdAt: at(5)
      })
      await image(maya.actorId, fediverseId, 5)
      for (const minutes of [4, 3]) {
        const statusId = await storeMergedBlueskyPost(database, {
          ...maya,
          rkey: `media${minutes}`,
          createdAt: at(minutes)
        })
        await image(maya.blueskyActorId, statusId, minutes)
      }
      const audience = {
        isOwner: false,
        isFollower: false,
        publicOnly: false,
        visibleToActorId: viewer.id,
        includeFollowersOnly: false,
        followersAudience: null
      }
      const sources: ProfileStatusSource[] = [
        { actorId: maya.actorId, audience },
        { actorId: maya.blueskyActorId, audience }
      ]
      const page = await readProfileAttachments(database, sources, {
        limit: 2
      })
      expect(page.map((item) => item.createdAt)).toEqual([at(10), at(5)])
      await db.deleteFrom('attachments').execute()
    })
  })
})
