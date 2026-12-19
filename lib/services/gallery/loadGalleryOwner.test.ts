import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'

import { loadGalleryOwner } from './loadGalleryOwner'

describe('loadGalleryOwner', () => {
  const { database, prepare } = getTestDatabaseWithInstance()
  let localHandle: string
  let remoteHandle: string

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    const local = (await database.getActorFromId({ id: ACTOR1_ID }))!
    localHandle = encodeURIComponent(`@${local.username}@${local.domain}`)
    // The seeded remote actor, `https://llun.dev/users/test1`.
    const remote = await database.getActorFromId({ id: EXTERNAL_ACTOR1 })
    expect(remote).toBeTruthy()
    remoteHandle = encodeURIComponent(`@${remote!.username}@${remote!.domain}`)
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('finds a local account by its @user@domain segment', async () => {
    expect((await loadGalleryOwner(database, localHandle))?.id).toBe(ACTOR1_ID)
  })

  it.each([
    ['a remote actor', () => remoteHandle],
    ['a missing actor', () => encodeURIComponent('@nobody@llun.test')],
    ['no leading @', () => 'test1@llun.test'],
    ['no domain', () => '@test1'],
    ['an extra part', () => encodeURIComponent('@test1@llun.test@x')],
    ['a malformed escape', () => '%E0%A4%A']
  ])('answers null for %s', async (_, param) => {
    expect(await loadGalleryOwner(database, param())).toBeNull()
  })
})
