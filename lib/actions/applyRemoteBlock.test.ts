import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'

import { applyRemoteBlock } from './applyRemoteBlock'

vi.mock('@/lib/actions/utils', () => ({
  recordActorIfNeeded: ({ actorId }: { actorId: string }) =>
    Promise.resolve({ id: actorId })
}))

describe('applyRemoteBlock', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  const block = (id: string) =>
    applyRemoteBlock({
      database,
      activity: {
        id,
        type: 'Block',
        actor: EXTERNAL_ACTOR1,
        object: ACTOR1_ID
      },
      targetActorId: ACTOR1_ID
    })

  it('refuses a Block whose id is on another server, storing nothing', async () => {
    for (const id of ['https://victim.example/blocks/1', 'not-a-url']) {
      await expect(block(id)).resolves.toBeNull()
      await expect(database.getBlockByUri({ uri: id })).resolves.toBeNull()
    }
    await expect(
      database.getBlock({ actorId: EXTERNAL_ACTOR1, targetActorId: ACTOR1_ID })
    ).resolves.toBeNull()
  })

  it('stores a Block the actor names on its own server', async () => {
    const id = `${EXTERNAL_ACTOR1}#blocks/1`
    await expect(block(id)).resolves.toMatchObject({
      actorId: EXTERNAL_ACTOR1,
      targetActorId: ACTOR1_ID,
      uri: id
    })
  })
})
