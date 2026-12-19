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

import { notifyPollEnded, pollEndedGroupKey } from './notifyPollEnded'

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

describe('notifyPollEnded', () => {
  const { database, prepare } = createTestDatabase()
  const now = Date.now()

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

  const createPoll = async (
    actorId: string,
    endAt: number,
    options: { to?: string[]; cc?: string[] } = {}
  ) => {
    const id = `${actorId}/statuses/${randomBytes(8).toString('hex')}`
    await database.createPoll({
      id,
      url: id,
      actorId,
      to: options.to ?? [ACTIVITY_STREAM_PUBLIC],
      cc: options.cc ?? [],
      text: 'Best winter riding snack?',
      choices: ['Flapjack', 'Banana'],
      endAt
    })
    return id
  }

  // The job as queued for the poll's current deadline.
  const runJob = async (pollId: string) => {
    const status = await database.getStatus({ statusId: pollId })
    if (status?.type !== 'Poll') throw new Error('not a poll')
    await notifyPollEnded({
      database,
      statusId: pollId,
      endAt: status.endAt,
      currentTime: now
    })
  }

  const pollNotifications = async (actorId: string, statusId: string) =>
    (
      await database.getNotifications({
        actorId,
        limit: 100,
        types: ['poll']
      })
    ).filter((notification) => notification.statusId === statusId)

  it('notifies the local author and each local voter once the poll ended', async () => {
    const pollId = await createPoll(ACTOR1_ID, now - 1000)
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR2_ID,
      choice: 0
    })
    await database.createPollAnswer({
      statusId: pollId,
      actorId: EXTERNAL_ACTOR1,
      choice: 1
    })

    await runJob(pollId)

    for (const recipient of [ACTOR1_ID, ACTOR2_ID]) {
      const [notification] = await pollNotifications(recipient, pollId)
      expect(notification).toMatchObject({
        type: 'poll',
        sourceActorId: ACTOR1_ID,
        groupKey: pollEndedGroupKey(pollId)
      })
    }
    // A remote voter's server tells them.
    expect(await pollNotifications(EXTERNAL_ACTOR1, pollId)).toHaveLength(0)
    expect(sendNotificationAlerts).toHaveBeenCalledTimes(2)
  })

  it('adds nothing when it runs again for the same poll', async () => {
    const pollId = await createPoll(ACTOR1_ID, now - 1000)
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR3_ID,
      choice: 0
    })
    await runJob(pollId)
    await runJob(pollId)
    expect(await pollNotifications(ACTOR3_ID, pollId)).toHaveLength(1)
    expect(await pollNotifications(ACTOR1_ID, pollId)).toHaveLength(1)
  })

  it('does nothing before the poll ends (its deadline moved later)', async () => {
    const pollId = await createPoll(ACTOR1_ID, now + 60_000)
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR2_ID,
      choice: 0
    })
    await runJob(pollId)
    expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(0)
    expect(await pollNotifications(ACTOR1_ID, pollId)).toHaveLength(0)
  })

  it('skips a voter who can no longer read the poll', async () => {
    // A direct poll addressed to ACTOR3 only; ACTOR2's vote predates that.
    const pollId = await createPoll(ACTOR1_ID, now - 1000, {
      to: [ACTOR3_ID],
      cc: []
    })
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR2_ID,
      choice: 0
    })
    await runJob(pollId)
    expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(0)
    expect(await pollNotifications(ACTOR1_ID, pollId)).toHaveLength(1)
  })

  it('does not notify a remote author', async () => {
    const pollId = await createPoll(EXTERNAL_ACTOR1, now - 1000)
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR2_ID,
      choice: 0
    })
    await runJob(pollId)
    expect(await pollNotifications(EXTERNAL_ACTOR1, pollId)).toHaveLength(0)
    expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(1)
  })

  it('does nothing for a deadline the poll no longer has, even after a dismiss', async () => {
    const firstEndAt = now - 5000
    const pollId = await createPoll(ACTOR1_ID, firstEndAt)
    await database.createPollAnswer({
      statusId: pollId,
      actorId: ACTOR2_ID,
      choice: 0
    })
    // The deadline moved: the run queued for the old one adds nothing.
    await database.updatePoll({
      statusId: pollId,
      choices: [],
      endAt: now - 1000
    })
    await notifyPollEnded({
      database,
      statusId: pollId,
      endAt: firstEndAt,
      currentTime: now
    })
    expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(0)

    await runJob(pollId)
    const [notification] = await pollNotifications(ACTOR2_ID, pollId)
    expect(notification).toBeDefined()
    await database.deleteNotification(notification.id)
    // A late run for the old deadline does not bring it back.
    await notifyPollEnded({
      database,
      statusId: pollId,
      endAt: firstEndAt,
      currentTime: now
    })
    expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(0)
  })

  it('skips a voter who blocked the author domain unless they follow the author', async () => {
    // ACTOR1 follows EXTERNAL_ACTOR1 (seed); ACTOR2 does not.
    const pollId = await createPoll(EXTERNAL_ACTOR1, now - 1000)
    for (const actorId of [ACTOR1_ID, ACTOR2_ID]) {
      await database.createPollAnswer({ statusId: pollId, actorId, choice: 0 })
      await database.createActorDomainBlock({ actorId, domain: 'llun.dev' })
    }
    try {
      await runJob(pollId)
      expect(await pollNotifications(ACTOR2_ID, pollId)).toHaveLength(0)
      expect(await pollNotifications(ACTOR1_ID, pollId)).toHaveLength(1)
    } finally {
      for (const actorId of [ACTOR1_ID, ACTOR2_ID]) {
        await database.deleteActorDomainBlock({ actorId, domain: 'llun.dev' })
      }
    }
  })
})
