import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { resolveGalleryAccount } from '@/lib/services/gallery/resolveGalleryAccount'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'

// Galleries exist only for profiles this server hosts. A hosted Bluesky
// identity's row carries its owner's accountId but is not one of them.
describe('resolveGalleryAccount', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('resolves a local profile and refuses an account-owned Bluesky actor', async () => {
    const owner = await database.getActorFromEmail({ email: seedActor1.email })
    const owned = await storeOwnedBlueskyActor(database, db, {
      key: 'galleryowned',
      accountId: owner!.account!.id
    })

    const local = await resolveGalleryAccount({
      database,
      encodedAccountId: owner!.id,
      currentActor: null
    })
    expect(local?.owner.id).toBe(owner!.id)

    expect(
      await resolveGalleryAccount({
        database,
        encodedAccountId: owned.actorId,
        currentActor: null
      })
    ).toBeNull()
  })
})
