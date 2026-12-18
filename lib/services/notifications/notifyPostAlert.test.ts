/** @vitest-size medium */
import { randomBytes } from 'crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { ACTOR4_ID } from '@/lib/stub/seed/actor4'
import { ACTOR5_ID } from '@/lib/stub/seed/actor5'
import { FollowStatus } from '@/lib/types/domain/follow'
import { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  POST_ALERT_REAL_TIME_WINDOW_MS,
  notifyPostAlert
} from './notifyPostAlert'

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

// In the seed ACTOR3 follows ACTOR2 and ACTOR4; ACTOR3 turns post alerts on
// for ACTOR2 here.
describe('notifyPostAlert', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      notify: true
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(sendNotificationAlerts).mockClear()
  })

  const post = async (
    actorId: string,
    options: {
      to?: string[]
      cc?: string[]
      reply?: string
      language?: string
    } = {}
  ): Promise<Status> => {
    const id = `${actorId}/statuses/${randomBytes(8).toString('hex')}`
    await database.createNote({
      id,
      url: id,
      actorId,
      to: options.to ?? [ACTIVITY_STREAM_PUBLIC],
      cc: options.cc ?? [`${actorId}/followers`],
      reply: options.reply,
      language: options.language,
      text: 'A new post'
    })
    return (await database.getStatus({ statusId: id, withReplies: false }))!
  }

  const alertsFor = async (statusId: string, actorId = ACTOR3_ID) =>
    (
      await database.getNotifications({
        actorId,
        limit: 100,
        types: ['status']
      })
    ).filter((notification) => notification.statusId === statusId)

  it('notifies a follower with post alerts on, and sends its push and email', async () => {
    const status = await post(ACTOR2_ID)
    await notifyPostAlert({ database, status })
    const [alert] = await alertsFor(status.id)
    expect(alert).toMatchObject({
      type: 'status',
      sourceActorId: ACTOR2_ID,
      filtered: false
    })
    expect(sendNotificationAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR3_ID,
        events: [
          expect.objectContaining({
            type: 'status',
            renderEmailContent: expect.any(Function)
          })
        ]
      })
    )
    // The email is rendered only when sendNotificationAlerts sends it.
    const [{ events }] = vi.mocked(sendNotificationAlerts).mock.calls[0]
    expect(events[0].emailContent).toBeUndefined()
    expect(await events[0].renderEmailContent?.()).toMatchObject({
      subject: expect.stringContaining('New post from')
    })
  })

  it('does not notify for an account followed without post alerts', async () => {
    const status = await post(ACTOR4_ID)
    await notifyPostAlert({ database, status })
    expect(
      (
        await database.getNotifications({
          actorId: ACTOR3_ID,
          limit: 100,
          types: ['status']
        })
      ).filter((notification) => notification.statusId === status.id)
    ).toHaveLength(0)
  })

  it('does not notify for a repost', async () => {
    const original = await post(ACTOR4_ID)
    const repost = (await database.createAnnounce({
      id: `${ACTOR2_ID}/statuses/${randomBytes(8).toString('hex')}/activity`,
      actorId: ACTOR2_ID,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: original.id
    })) as Status
    await notifyPostAlert({ database, status: repost })
    expect(await alertsFor(repost.id)).toHaveLength(0)
  })

  it('skips a reply to someone else but alerts on a self-thread', async () => {
    const other = await post(ACTOR4_ID)
    const reply = await post(ACTOR2_ID, { reply: other.id })
    await notifyPostAlert({ database, status: reply })
    expect(await alertsFor(reply.id)).toHaveLength(0)

    const first = await post(ACTOR2_ID)
    const selfReply = await post(ACTOR2_ID, { reply: first.id })
    await notifyPostAlert({ database, status: selfReply })
    expect(await alertsFor(selfReply.id)).toHaveLength(1)
  })

  it('does not notify for a direct post', async () => {
    const status = await post(ACTOR2_ID, { to: [ACTOR3_ID], cc: [] })
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id)).toHaveLength(0)
  })

  it('does not notify for a post older than the real-time window', async () => {
    const status = await post(ACTOR2_ID)
    await notifyPostAlert({
      database,
      status,
      currentTime: status.createdAt + POST_ALERT_REAL_TIME_WINDOW_MS + 1
    })
    expect(await alertsFor(status.id)).toHaveLength(0)
  })

  it('does not notify while the follower mutes the author', async () => {
    await database.createMute({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      notifications: false,
      endsAt: null
    })
    const status = await post(ACTOR2_ID)
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id)).toHaveLength(0)
    await database.deleteMute({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID
    })
  })

  it('does not notify across a block in either direction', async () => {
    for (const [actorId, targetActorId] of [
      [ACTOR3_ID, ACTOR2_ID],
      [ACTOR2_ID, ACTOR3_ID]
    ]) {
      await database.createBlock({
        actorId,
        targetActorId,
        uri: `${actorId}/blocks/${randomBytes(4).toString('hex')}`
      })
      const status = await post(ACTOR2_ID)
      await notifyPostAlert({ database, status })
      expect(await alertsFor(status.id)).toHaveLength(0)
      await database.deleteBlock({ actorId, targetActorId })
    }
  })

  it('does not notify while the follower blocks the author domain', async () => {
    await database.createActorDomainBlock({
      actorId: ACTOR3_ID,
      domain: 'llun.test'
    })
    const status = await post(ACTOR2_ID)
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id)).toHaveLength(0)
    await database.deleteActorDomainBlock({
      actorId: ACTOR3_ID,
      domain: 'llun.test'
    })
  })

  it('keeps to the languages the follow is limited to', async () => {
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      languages: ['th']
    })
    const english = await post(ACTOR2_ID, { language: 'en' })
    await notifyPostAlert({ database, status: english })
    expect(await alertsFor(english.id)).toHaveLength(0)
    const thai = await post(ACTOR2_ID, { language: 'th' })
    await notifyPostAlert({ database, status: thai })
    expect(await alertsFor(thai.id)).toHaveLength(1)
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      languages: null
    })
  })

  it('does not notify a follow request that is not accepted yet', async () => {
    // In the seed ACTOR5 has only requested to follow ACTOR1.
    await database.updateFollowPreferences({
      actorId: ACTOR5_ID,
      targetActorId: ACTOR1_ID,
      notify: true
    })
    const follow = await database.getAcceptedOrRequestedFollow({
      actorId: ACTOR5_ID,
      targetActorId: ACTOR1_ID
    })
    expect(follow).toMatchObject({
      status: FollowStatus.enum.Requested,
      notify: true
    })
    const status = await post(ACTOR1_ID)
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id, ACTOR5_ID)).toHaveLength(0)
  })

  it('notifies for a followers-only post the follower can read', async () => {
    const status = await post(ACTOR2_ID, {
      to: [`${ACTOR2_ID}/followers`],
      cc: []
    })
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id)).toHaveLength(1)
  })

  it('does not notify the author about their own post', async () => {
    await database.createFollow({
      actorId: ACTOR2_ID,
      targetActorId: ACTOR2_ID,
      inbox: `${ACTOR2_ID}/inbox`,
      sharedInbox: `${ACTOR2_ID}/inbox`,
      status: FollowStatus.enum.Accepted
    })
    await database.updateFollowPreferences({
      actorId: ACTOR2_ID,
      targetActorId: ACTOR2_ID,
      notify: true
    })
    const status = await post(ACTOR2_ID)
    await notifyPostAlert({ database, status })
    expect(await alertsFor(status.id, ACTOR2_ID)).toHaveLength(0)
    expect(await alertsFor(status.id)).toHaveLength(1)
  })
})
