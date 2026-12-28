import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { sendRouteMapUpdate } from '@/lib/services/fitness-files/sendRouteMapUpdate'
import { getQueue } from '@/lib/services/queue'
import { clearCreatedUnsent } from '@/lib/services/statuses/clearCreatedUnsent'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({ publish: vi.fn() })
}))

describe('sendRouteMapUpdate', () => {
  const { database, prepare } = createTestDatabase()
  let statusId: string
  let counter = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    vi.mocked(getQueue().publish).mockReset()
    counter += 1
    statusId = `${ACTOR1_ID}/statuses/route-map-update-${counter}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'Morning run',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdUnsent: true
    })
  })

  const readStatus = async () =>
    (await database.getStatus({ statusId })) as Status

  const addMap = async () => {
    await database.setStatusRouteMapUpdateOwed({ statusId, owed: true })
    const attachment = await database.createAttachment({
      actorId: ACTOR1_ID,
      statusId,
      mediaType: 'image/webp',
      url: `https://llun.test/${counter}.webp`,
      isRouteMap: true
    })
    return attachment.id
  }

  const send = (addedAttachmentIds: string[]) =>
    sendRouteMapUpdate({
      database,
      actorId: ACTOR1_ID,
      statusId,
      addedAttachmentIds,
      changed: true,
      messageId: 'route-map-update'
    })

  it('sends a change of this run although another run cleared the mark', async () => {
    const mapId = await addMap()
    await database.clearStatusCreatedUnsent({ statusId })
    await database.setStatusRouteMapUpdateOwed({ statusId, owed: false })

    await send([mapId])

    expect(getQueue().publish).toHaveBeenCalledTimes(1)
  })

  it('stays owed when the edit cannot be recorded', async () => {
    const mapId = await addMap()
    await database.clearStatusCreatedUnsent({ statusId })
    vi.spyOn(database, 'appendStatusHistory').mockRejectedValueOnce(
      new Error('database is locked')
    )

    await send([mapId])

    expect(getQueue().publish).toHaveBeenCalledTimes(1)
    expect(await readStatus()).toHaveProperty('routeMapUpdateOwed', true)

    await send([mapId])

    expect(await readStatus()).not.toHaveProperty('routeMapUpdateOwed')
  })

  it('stays owed when the post is first sent while the job takes it for unsent', async () => {
    const mapId = await addMap()
    const setOwed = database.setStatusRouteMapUpdateOwed.bind(database)
    vi.spyOn(database, 'setStatusRouteMapUpdateOwed').mockImplementationOnce(
      async (params) => {
        await database.clearStatusCreatedUnsent({ statusId })
        await setOwed(params)
      }
    )

    await send([mapId])

    expect(getQueue().publish).not.toHaveBeenCalled()
    expect(await readStatus()).toHaveProperty('routeMapUpdateOwed', true)
  })

  it('is owed when the copy being sent was read before the map changed', async () => {
    const copy = await readStatus()
    await send([await addMap()])
    expect(await readStatus()).not.toHaveProperty('routeMapUpdateOwed')

    await clearCreatedUnsent(database, [copy])

    expect(await readStatus()).toHaveProperty('routeMapUpdateOwed', true)
  })

  it('is not owed when the copy being sent has the current map', async () => {
    await send([await addMap()])
    const copy = await readStatus()
    // Another photo is no map change.
    await database.createAttachment({
      actorId: ACTOR1_ID,
      statusId,
      mediaType: 'image/webp',
      url: `https://llun.test/photo-${counter}.webp`
    })

    await clearCreatedUnsent(database, [copy])

    expect(await readStatus()).not.toHaveProperty('createdUnsent')
    expect(await readStatus()).not.toHaveProperty('routeMapUpdateOwed')
  })
})
