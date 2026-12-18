import { getNotificationGroup } from '@/lib/services/notifications/getNotificationGroup'
import { GroupedNotification } from '@/lib/services/notifications/groupNotifications'
import { urlToId } from '@/lib/utils/urlToId'

const base: GroupedNotification = {
  id: 'n1',
  actorId: 'https://llun.test/users/me',
  type: 'like',
  sourceActorId: 'https://other.test/users/alice',
  statusId: 'https://other.test/statuses/1',
  isRead: false,
  filtered: false,
  groupKey: 'like:https://other.test/statuses/1',
  createdAt: 1000,
  updatedAt: 1000
}

describe('getNotificationGroup', () => {
  it('names the report of an admin.report group for the envelope to attach', () => {
    const result = getNotificationGroup({
      ...base,
      type: 'admin_report',
      statusId: undefined,
      groupKey: 'report:report-1'
    })
    expect(result.group.type).toBe('admin.report')
    expect(result.reportId).toBe('report-1')
    expect(getNotificationGroup(base).reportId).toBeUndefined()
  })

  it('maps a grouped notification to a Mastodon NotificationGroup', () => {
    const { group } = getNotificationGroup({
      ...base,
      groupedActors: [
        'https://other.test/users/alice',
        'https://other.test/users/bob'
      ],
      groupedCount: 2
    })

    expect(group).toMatchObject({
      group_key: 'like:https://other.test/statuses/1',
      notifications_count: 2,
      type: 'favourite',
      // A JSON *number* derived from the most-recent member's createdAt (1000ms
      // epoch) — Mastodon clients decode most_recent_notification_id as an Int
      // and crash on a string. page_max_id keeps the real UUID cursor.
      most_recent_notification_id: 1000,
      page_max_id: 'n1',
      // ISO-8601 of the group's most-recent notification createdAt (1000ms epoch).
      latest_page_notification_at: '1970-01-01T00:00:01.000Z',
      status_id: urlToId('https://other.test/statuses/1')
    })
    // Guard the wire type: a regression back to the UUID string re-crashes the
    // Mastodon iOS app (typeMismatch, expected Int).
    expect(typeof group.most_recent_notification_id).toBe('number')
    expect(group.sample_account_ids).toEqual([
      urlToId('https://other.test/users/alice'),
      urlToId('https://other.test/users/bob')
    ])
  })

  it('uses the notification id as the group key for ungrouped notifications', () => {
    const { group, sampleActorIds } = getNotificationGroup({
      ...base,
      groupKey: undefined,
      groupedActors: undefined,
      groupedCount: 1
    })

    expect(group.group_key).toBe('n1')
    expect(group.notifications_count).toBe(1)
    expect(sampleActorIds).toEqual(['https://other.test/users/alice'])
  })

  it('omits status_id for notifications without a status', () => {
    const { group, statusId } = getNotificationGroup({
      ...base,
      type: 'follow',
      statusId: undefined
    })

    expect(group.status_id).toBeUndefined()
    expect(group.type).toBe('follow')
    expect(statusId).toBeUndefined()
  })
})
