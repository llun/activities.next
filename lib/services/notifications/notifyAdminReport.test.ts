/** @vitest-size medium */
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getMastodonNotification } from '@/lib/services/notifications/getMastodonNotification'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'

import {
  adminReportGroupKey,
  getReportIdFromGroupKey
} from './adminReportGroupKey'
import { notifyAdminReport } from './notifyAdminReport'

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

// ACTOR1's account is the admin here; ACTOR2 and ACTOR3 are members.
describe('notifyAdminReport', () => {
  const { database, db, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    const admin = await database.getActorFromId({ id: ACTOR1_ID })
    await db
      .updateTable('accounts')
      .set({ role: 'admin' })
      .where('id', '=', admin!.account!.id)
      .execute()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(sendNotificationAlerts).mockClear()
  })

  const reportNotifications = (actorId: string) =>
    database.getNotifications({
      actorId,
      limit: 100,
      types: ['admin_report']
    })

  it('picks one profile per admin account', async () => {
    expect(await database.getAdminNotificationActorIds()).toEqual([ACTOR1_ID])
  })

  it('leaves out an admin who has not confirmed their email', async () => {
    const admin = await database.getActorFromId({ id: ACTOR1_ID })
    const accountId = admin!.account!.id
    const before = await db
      .selectFrom('accounts')
      .select(['verificationCode', 'emailVerified'])
      .where('id', '=', accountId)
      .executeTakeFirstOrThrow()
    await db
      .updateTable('accounts')
      .set({ verificationCode: 'pending-code', emailVerified: false })
      .where('id', '=', accountId)
      .execute()
    try {
      expect(await database.getAdminNotificationActorIds()).toEqual([])
    } finally {
      await db
        .updateTable('accounts')
        .set(before)
        .where('id', '=', accountId)
        .execute()
    }
    expect(await database.getAdminNotificationActorIds()).toEqual([ACTOR1_ID])
  })

  it('notifies the admins of a new report, and the Mastodon entity carries it', async () => {
    const report = await database.createReport({
      actorId: ACTOR2_ID,
      targetActorId: EXTERNAL_ACTOR1,
      category: 'spam',
      statusIds: []
    })
    await notifyAdminReport({ database, report })

    const notifications = await reportNotifications(ACTOR1_ID)
    const notification = notifications.find(
      (item) => getReportIdFromGroupKey(item.groupKey) === report.id
    )
    expect(notification).toMatchObject({
      type: 'admin_report',
      sourceActorId: ACTOR2_ID,
      groupKey: adminReportGroupKey(report.id)
    })
    expect(await reportNotifications(ACTOR2_ID)).toHaveLength(0)
    expect(await reportNotifications(ACTOR3_ID)).toHaveLength(0)
    expect(sendNotificationAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        events: [
          expect.objectContaining({
            type: 'admin_report',
            emailContent: expect.objectContaining({
              subject: expect.any(String)
            })
          })
        ]
      })
    )

    expect(
      await getMastodonNotification(database, notification!, {
        currentActorId: ACTOR1_ID
      })
    ).toBeNull()
    const entity = await getMastodonNotification(database, notification!, {
      currentActorId: ACTOR1_ID,
      viewerIsAdmin: true
    })
    expect(entity).toMatchObject({
      type: 'admin.report',
      report: {
        id: report.id,
        category: 'spam',
        target_account: expect.objectContaining({ id: expect.any(String) })
      }
    })
  })

  it('stays quiet while another report about the same account is open', async () => {
    const before = (await reportNotifications(ACTOR1_ID)).length
    const report = await database.createReport({
      actorId: ACTOR3_ID,
      targetActorId: EXTERNAL_ACTOR1,
      category: 'other'
    })
    await notifyAdminReport({ database, report })
    expect(await reportNotifications(ACTOR1_ID)).toHaveLength(before)
  })

  it('does not tell an admin about their own report', async () => {
    const before = (await reportNotifications(ACTOR1_ID)).length
    const report = await database.createReport({
      actorId: ACTOR1_ID,
      targetActorId: ACTOR3_ID
    })
    await notifyAdminReport({ database, report })
    expect(await reportNotifications(ACTOR1_ID)).toHaveLength(before)
    expect(sendNotificationAlerts).not.toHaveBeenCalled()
  })

  it('reads the report id back from the group key', () => {
    expect(getReportIdFromGroupKey(adminReportGroupKey('abc'))).toBe('abc')
    expect(getReportIdFromGroupKey('report:')).toBeNull()
    expect(getReportIdFromGroupKey('poll:abc')).toBeNull()
    expect(getReportIdFromGroupKey(undefined)).toBeNull()
  })
})
