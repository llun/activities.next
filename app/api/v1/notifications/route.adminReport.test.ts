/** @vitest-size medium */
import { NextRequest } from 'next/server'

import { GET as getV1Notification } from '@/app/api/v1/notifications/[id]/route'
import { GET as getV1Notifications } from '@/app/api/v1/notifications/route'
import { GET as getV1UnreadCount } from '@/app/api/v1/notifications/unread_count/route'
import { GET as getV2NotificationGroup } from '@/app/api/v2/notifications/[group_key]/route'
import { GET as getV2Notifications } from '@/app/api/v2/notifications/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { adminReportGroupKey } from '@/lib/services/notifications/adminReportGroupKey'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { Actor } from '@/lib/types/domain/actor'

let mockDatabase: Database | null = null
let mockCurrentActor: Actor | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

// The OAuth guard is covered by its own tests; here the caller is actor1, as
// the database loads it now (its account's role included).
vi.mock('@/lib/services/guards/OAuthGuard', () => ({
  OAuthGuardAnyScope:
    (
      _scopes: unknown[],
      handle: (
        req: NextRequest,
        context: {
          currentActor: Actor
          database: Database | null
          params: Promise<Record<string, string>>
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest, context: { params: Promise<Record<string, string>> }) =>
      handle(req, {
        currentActor: mockCurrentActor!,
        database: mockDatabase,
        params: context.params
      })
}))

const get = (path: string) =>
  new NextRequest(`https://llun.test${path}`, { method: 'GET' })

// A report filed by actor2 notified actor1 while actor1's account was an
// admin. Once the account is no longer an admin, the Mastodon API leaves the
// row out everywhere: lists, single reads, and counts.
describe('admin.report notifications for a former admin', () => {
  const { database, db, prepare } = createTestDatabase()
  let notificationId: string
  let reportId: string
  let accountId: string

  const setRole = async (role: string | null) => {
    await db
      .updateTable('accounts')
      .set({ role })
      .where('id', '=', accountId)
      .execute()
    mockCurrentActor = await database.getActorFromId({ id: ACTOR1_ID })
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    const actor = await database.getActorFromId({ id: ACTOR1_ID })
    accountId = actor!.account!.id
    const report = await database.createReport({
      actorId: ACTOR2_ID,
      targetActorId: EXTERNAL_ACTOR1,
      category: 'spam',
      statusIds: []
    })
    reportId = report.id
    const notification = await database.createNotification({
      actorId: ACTOR1_ID,
      type: 'admin_report',
      sourceActorId: ACTOR2_ID,
      groupKey: adminReportGroupKey(report.id)
    })
    notificationId = notification.id
  })

  afterAll(async () => {
    mockDatabase = null
    mockCurrentActor = null
    await database.destroy()
  })

  const v1List = async () => {
    const response = await getV1Notifications(get('/api/v1/notifications'), {
      params: Promise.resolve({})
    })
    return (await response.json()) as { id: string; type: string }[]
  }
  const v1Single = () =>
    getV1Notification(get(`/api/v1/notifications/${notificationId}`), {
      params: Promise.resolve({ id: notificationId })
    })
  const v1UnreadCount = async () => {
    const response = await getV1UnreadCount(
      get('/api/v1/notifications/unread_count'),
      { params: Promise.resolve({}) }
    )
    return ((await response.json()) as { count: number }).count
  }
  const v2List = async () => {
    const response = await getV2Notifications(get('/api/v2/notifications'), {
      params: Promise.resolve({})
    })
    return (await response.json()) as {
      notification_groups: { group_key: string; type: string }[]
    }
  }
  // The list hands out `ungrouped-<id>` (admin.report never groups); the
  // row's own `report:<id>` key resolves too.
  const v2Single = (groupKey = `ungrouped-${notificationId}`) =>
    getV2NotificationGroup(get(`/api/v2/notifications/${groupKey}`), {
      params: Promise.resolve({ group_key: groupKey })
    })

  it('shows the report to an admin', async () => {
    await setRole('admin')
    expect((await v1List()).map((item) => item.type)).toContain('admin.report')
    const single = await v1Single()
    expect(single.status).toBe(200)
    expect(await single.json()).toMatchObject({
      type: 'admin.report',
      report: { id: reportId }
    })
    expect(await v1UnreadCount()).toBe(1)
    expect((await v2List()).notification_groups).toContainEqual(
      expect.objectContaining({
        group_key: `ungrouped-${notificationId}`,
        type: 'admin.report',
        report: expect.objectContaining({ id: reportId })
      })
    )
    for (const key of [undefined, adminReportGroupKey(reportId)]) {
      const group = await v2Single(key)
      expect(group.status).toBe(200)
      expect(await group.json()).toMatchObject({
        notification_groups: [
          { type: 'admin.report', report: { id: reportId } }
        ]
      })
    }
  })

  it('leaves the row out of v1 and v2 once the account is no longer an admin', async () => {
    await setRole(null)
    expect((await v1List()).map((item) => item.type)).not.toContain(
      'admin.report'
    )
    expect((await v1Single()).status).toBe(404)
    expect(await v1UnreadCount()).toBe(0)
    expect(
      (await v2List()).notification_groups.map((group) => group.type)
    ).not.toContain('admin.report')
    expect((await v2Single()).status).toBe(404)
    expect((await v2Single(adminReportGroupKey(reportId))).status).toBe(404)
  })

  it('leaves it out for an admin account awaiting confirmation', async () => {
    await setRole('admin')
    await db
      .updateTable('accounts')
      .set({ verificationCode: 'pending', emailVerified: false })
      .where('id', '=', accountId)
      .execute()
    mockCurrentActor = await database.getActorFromId({ id: ACTOR1_ID })
    expect((await v1Single()).status).toBe(404)
    expect((await v2Single()).status).toBe(404)
  })
})
