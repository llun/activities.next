import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'

// The stored row itself, for what the Database interface cannot show: a
// soft-deleted row, and `updatedAt` moved back so a write that bumped it
// could not hide inside the same millisecond.
describe('setGalleryGearClockOffset on the stored row', () => {
  const { actors } = DatabaseSeed
  const instance = getTestDatabaseWithInstance(true)
  const { database } = instance

  beforeAll(async () => {
    await instance.prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  const readRow = (id: string) =>
    instance.db
      .selectFrom('gallery_gears')
      .select(['clockOffsetSeconds', 'updatedAt'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

  it('leaves updatedAt as it was', async () => {
    const gear = await database.createGalleryGear({
      actorId: actors.primary.id,
      kind: 'camera',
      name: 'Clock offset updatedAt'
    })
    const earlier = new Date('2020-01-01T00:00:00.000Z')
    await instance.db
      .updateTable('gallery_gears')
      .set({ updatedAt: earlier })
      .where('id', '=', gear.id)
      .execute()

    const updated = await database.setGalleryGearClockOffset({
      id: gear.id,
      actorId: actors.primary.id,
      clockOffsetSeconds: 120
    })

    expect(updated?.updatedAt).toBe(earlier.getTime())
    expect(updated?.clockOffsetSeconds).toBe(120)
  })

  it('does not write to a deleted camera', async () => {
    const gear = await database.createGalleryGear({
      actorId: actors.primary.id,
      kind: 'camera',
      name: 'Clock offset deleted'
    })
    await database.deleteGalleryGear({
      id: gear.id,
      actorId: actors.primary.id
    })

    expect(
      await database.setGalleryGearClockOffset({
        id: gear.id,
        actorId: actors.primary.id,
        clockOffsetSeconds: 120
      })
    ).toBeNull()
    expect((await readRow(gear.id)).clockOffsetSeconds).toBeNull()
  })
})
