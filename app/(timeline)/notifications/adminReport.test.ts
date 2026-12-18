import type { Database } from '@/lib/database/types'

import { resolveAdminReport } from './adminReport'

const report = {
  id: 'report-1',
  actorId: 'https://junk.example/users/mira',
  targetActorId: 'https://junk.example/users/quickdeals',
  category: 'spam' as const,
  statusIds: ['a', 'b']
}

const makeDatabase = () =>
  ({
    getReportById: vi.fn(async () => report),
    getActorFromId: vi.fn(async ({ id }: { id: string }) =>
      id === report.targetActorId
        ? { id, username: 'quickdeals', domain: 'junk.example' }
        : { id, username: 'mira', domain: 'junk.example' }
    )
  }) as unknown as Database

describe('resolveAdminReport', () => {
  const notification = {
    type: 'admin_report' as const,
    groupKey: 'report:report-1'
  }

  it('names the target, sums the report up and links to it for an admin', async () => {
    expect(
      await resolveAdminReport(makeDatabase(), notification, true)
    ).toEqual({
      href: '/admin/reports/report-1',
      targetHandle: '@quickdeals@junk.example',
      // The reporter has no key here: the report came from their server.
      summary: 'Spam · 2 posts attached · forwarded from junk.example'
    })
  })

  it('tells a viewer who is no longer an admin nothing', async () => {
    const database = makeDatabase()
    expect(await resolveAdminReport(database, notification, false)).toBe(
      undefined
    )
    expect(database.getReportById).not.toHaveBeenCalled()
  })

  it('ignores other rows and a report that is gone', async () => {
    const database = makeDatabase()
    expect(
      await resolveAdminReport(
        database,
        { type: 'like', groupKey: 'report:report-1' },
        true
      )
    ).toBeUndefined()
    vi.mocked(database.getReportById).mockResolvedValueOnce(null)
    expect(
      await resolveAdminReport(database, notification, true)
    ).toBeUndefined()
  })
})
