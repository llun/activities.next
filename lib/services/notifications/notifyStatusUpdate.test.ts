/** @vitest-size medium */
import { randomBytes } from 'crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { notifyStatusUpdate } from './notifyStatusUpdate'

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

describe('notifyStatusUpdate', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(sendNotificationAlerts).mockClear()
  })

  const createPost = async (actorId: string, to = [ACTIVITY_STREAM_PUBLIC]) => {
    const id = `${actorId}/statuses/${randomBytes(8).toString('hex')}`
    await database.createNote({
      id,
      url: id,
      actorId,
      to,
      cc: [],
      text: 'Before the edit'
    })
    return id
  }

  const repost = (actorId: string, originalStatusId: string) =>
    database.createAnnounce({
      id: `${actorId}/statuses/${randomBytes(8).toString('hex')}/activity`,
      actorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId
    })

  const updates = async (actorId: string, statusId: string) =>
    (
      await database.getNotifications({
        actorId,
        limit: 100,
        types: ['update']
      })
    ).filter((notification) => notification.statusId === statusId)

  it('notifies the local accounts that reposted the edited post', async () => {
    const statusId = await createPost(ACTOR1_ID)
    await repost(ACTOR2_ID, statusId)
    await repost(EXTERNAL_ACTOR1, statusId)

    await notifyStatusUpdate({ database, statusId })

    const [notification] = await updates(ACTOR2_ID, statusId)
    expect(notification).toMatchObject({
      type: 'update',
      sourceActorId: ACTOR1_ID
    })
    expect(await updates(EXTERNAL_ACTOR1, statusId)).toHaveLength(0)
    expect(sendNotificationAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR2_ID,
        events: [expect.objectContaining({ type: 'update' })]
      })
    )
  })

  it('does not notify the author about their own repost', async () => {
    const statusId = await createPost(ACTOR1_ID)
    await repost(ACTOR1_ID, statusId)
    await notifyStatusUpdate({ database, statusId })
    expect(await updates(ACTOR1_ID, statusId)).toHaveLength(0)
  })

  it('skips a reposter who can no longer read the post', async () => {
    const statusId = await createPost(ACTOR1_ID, [ACTOR3_ID])
    await repost(ACTOR2_ID, statusId)
    await notifyStatusUpdate({ database, statusId })
    expect(await updates(ACTOR2_ID, statusId)).toHaveLength(0)
  })

  it('does not notify a reposter who blocked the author', async () => {
    const statusId = await createPost(ACTOR1_ID)
    await repost(ACTOR3_ID, statusId)
    await database.createBlock({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR1_ID,
      uri: `${ACTOR3_ID}/blocks/${randomBytes(4).toString('hex')}`
    })
    await notifyStatusUpdate({ database, statusId })
    expect(await updates(ACTOR3_ID, statusId)).toHaveLength(0)
  })

  it('skips a reposter who blocked the author domain unless they follow the author', async () => {
    // ACTOR1 follows EXTERNAL_ACTOR1 (seed); ACTOR2 does not.
    const statusId = await createPost(EXTERNAL_ACTOR1)
    await repost(ACTOR1_ID, statusId)
    await repost(ACTOR2_ID, statusId)
    for (const actorId of [ACTOR1_ID, ACTOR2_ID]) {
      await database.createActorDomainBlock({ actorId, domain: 'llun.dev' })
    }
    try {
      await notifyStatusUpdate({ database, statusId })
      expect(await updates(ACTOR2_ID, statusId)).toHaveLength(0)
      expect(await updates(ACTOR1_ID, statusId)).toHaveLength(1)
    } finally {
      for (const actorId of [ACTOR1_ID, ACTOR2_ID]) {
        await database.deleteActorDomainBlock({ actorId, domain: 'llun.dev' })
      }
    }
  })
})
