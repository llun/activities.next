import * as webpush from 'web-push'

import { Database } from '@/lib/database/types'
import { NotificationType } from '@/lib/types/database/operations'

import { PUSH_DELIVERY_TIMEOUT_MS, pushDeliveryAgent } from './pushEndpoint'
import { sendPushNotification } from './pushNotification'

vi.mock('web-push')
const mockWebpush = webpush as jest.Mocked<typeof webpush>

vi.mock('@/lib/config')
const { getConfig } = await vi.importMock<{ getConfig: jest.Mock }>(
  '@/lib/config'
)

vi.mock('./pushNotificationSettings', async () => ({
  shouldSendPushForNotification: vi.fn().mockResolvedValue(true)
}))

const pushConfig = {
  host: 'llun.test',
  push: {
    vapidPublicKey: 'test-public-key',
    vapidPrivateKey: 'test-private-key',
    vapidEmail: 'admin@example.com'
  }
}

const makeDb = (overrides: Partial<jest.Mocked<Database>> = {}) =>
  ({
    getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
      {
        id: 'sub1',
        actorId: 'https://llun.test/users/test1',
        endpoint: 'https://push.example.com/endpoint/abc',
        p256dh: 'key1',
        auth: 'auth1',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]),
    deletePushSubscription: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }) as unknown as Database

const sourceActor = {
  id: 'https://llun.test/users/source',
  username: 'source',
  name: 'Source User'
} as never

describe('sendPushNotification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getConfig.mockReturnValue(pushConfig)
    mockWebpush.setVapidDetails.mockReturnValue(undefined)
    mockWebpush.sendNotification.mockResolvedValue({} as never)
  })

  it('sends a notification to all subscriptions', async () => {
    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledTimes(1)
    expect(mockWebpush.sendNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://push.example.com/endpoint/abc'
      }),
      expect.stringContaining('"title"'),
      expect.objectContaining({ contentEncoding: expect.any(String) })
    )
  })

  it('sends a Mastodon-compatible payload with the standard fields', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          alerts: { favourite: true },
          standard: true,
          accessToken: 'token-abc',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor: {
        id: 'https://llun.test/users/source',
        username: 'source',
        name: 'Source User',
        iconUrl: 'https://llun.test/avatars/source.png'
      } as never,
      notificationId: 'notification-123'
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(
      mockWebpush.sendNotification.mock.calls[0][1] as string
    )
    expect(payload).toMatchObject({
      access_token: 'token-abc',
      preferred_locale: 'en',
      notification_id: 'notification-123',
      // `like` maps to the Mastodon `favourite` notification type.
      notification_type: 'favourite',
      icon: 'https://llun.test/avatars/source.png',
      title: 'New like',
      body: 'Source User liked your post'
    })
  })

  it('falls back to an empty access_token and notification_id when absent', async () => {
    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    const payload = JSON.parse(
      mockWebpush.sendNotification.mock.calls[0][1] as string
    )
    expect(payload.access_token).toBe('')
    expect(payload.notification_id).toBe('')
    expect(payload.notification_type).toBe('favourite')
  })

  it('uses standard aes128gcm encoding when the subscription is standard', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          alerts: { favourite: true },
          standard: true,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ contentEncoding: 'aes128gcm' })
    )
  })

  it('uses legacy aesgcm encoding when the subscription is not standard', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          alerts: { favourite: true },
          standard: false,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ contentEncoding: 'aesgcm' })
    )
  })

  it('skips a subscription whose policy is none', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'none',
          alerts: { favourite: true },
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('skips a subscription that disabled the alert for this type', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          // `like` maps to the Mastodon `favourite` alert, which is disabled.
          alerts: { favourite: false, mention: true },
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('sends when the alert for this type is enabled', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          alerts: { favourite: true },
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledTimes(1)
  })

  it('skips activity_import when the status alert is disabled', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint: 'https://push.example.com/endpoint/abc',
          p256dh: 'key1',
          auth: 'auth1',
          policy: 'all',
          // activity_import maps to the Mastodon `status` alert, disabled here.
          alerts: { status: false },
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.activity_import,
      sourceActor,
      skipSettingsCheck: true
    })

    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('says Bluesky kept the earlier version for an edit it did not show', async () => {
    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.bluesky_edit_not_shown,
      sourceActor
    })

    const payload = JSON.parse(
      mockWebpush.sendNotification.mock.calls[0][1] as string
    )
    expect(payload).toMatchObject({
      notification_type: 'status',
      title: 'Bluesky kept the earlier version',
      body: 'Bluesky kept the earlier version of your post. Open Notifications on the web to see it.'
    })
  })

  it.each([
    {
      type: NotificationType.enum.status,
      actorId: 'https://llun.test/users/test1',
      alert: 'status',
      title: 'New post',
      body: 'Source User posted'
    },
    {
      type: NotificationType.enum.poll,
      actorId: 'https://llun.test/users/test1',
      alert: 'poll',
      title: 'Poll ended',
      body: 'A poll you voted in has ended'
    },
    {
      type: NotificationType.enum.poll,
      actorId: 'https://llun.test/users/source',
      alert: 'poll',
      title: 'Poll ended',
      body: 'Your poll has ended'
    },
    {
      type: NotificationType.enum.update,
      actorId: 'https://llun.test/users/test1',
      alert: 'update',
      title: 'Post edited',
      body: 'Source User edited a post you reposted'
    },
    {
      type: NotificationType.enum.admin_report,
      actorId: 'https://llun.test/users/test1',
      alert: 'admin.report',
      title: 'New report',
      body: 'Source User filed a report'
    }
  ])(
    'pushes $type to $actorId as the $alert alert: $body',
    async ({ type, actorId, alert, title, body }) => {
      const db = makeDb()
      await sendPushNotification({ database: db, actorId, type, sourceActor })
      const payload = JSON.parse(
        mockWebpush.sendNotification.mock.calls[0][1] as string
      )
      expect(payload).toMatchObject({ notification_type: alert, title, body })
    }
  )

  it('skips sending when no subscriptions exist', async () => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([])
    } as never)

    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('skips sending when push is not configured', async () => {
    getConfig.mockReturnValueOnce({ host: 'llun.test' })

    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(db.getPushSubscriptionsForActor).not.toHaveBeenCalled()
    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('deletes expired subscription on 410 response', async () => {
    mockWebpush.sendNotification.mockRejectedValue(
      Object.assign(new Error('Gone'), { statusCode: 410 })
    )

    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(db.deletePushSubscription).toHaveBeenCalledWith({
      endpoint: 'https://push.example.com/endpoint/abc',
      actorId: 'https://llun.test/users/test1'
    })
  })

  it('deletes expired subscription on 404 response', async () => {
    mockWebpush.sendNotification.mockRejectedValue(
      Object.assign(new Error('Not Found'), { statusCode: 404 })
    )

    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(db.deletePushSubscription).toHaveBeenCalledWith({
      endpoint: 'https://push.example.com/endpoint/abc',
      actorId: 'https://llun.test/users/test1'
    })
  })

  // Regression (F125): delivery POSTed straight to whatever endpoint a row
  // held. It now refuses a restricted one outright, and for a name resolves
  // through an agent whose lookup refuses a restricted address at connect time.
  it('delivers through the guarded agent with a timeout', async () => {
    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({
        agent: pushDeliveryAgent,
        timeout: PUSH_DELIVERY_TIMEOUT_MS
      })
    )
  })

  it.each([
    'https://127.0.0.1/endpoint',
    'https://169.254.169.254/latest/meta-data',
    'http://push.example.com/endpoint',
    'https://localhost/endpoint'
  ])('does not deliver to the stored endpoint %s', async (endpoint: string) => {
    const db = makeDb({
      getPushSubscriptionsForActor: vi.fn().mockResolvedValue([
        {
          id: 'sub1',
          actorId: 'https://llun.test/users/test1',
          endpoint,
          p256dh: 'key1',
          auth: 'auth1',
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ])
    })
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(mockWebpush.sendNotification).not.toHaveBeenCalled()
  })

  it('does not delete subscription on other errors', async () => {
    mockWebpush.sendNotification.mockRejectedValue(
      Object.assign(new Error('Server Error'), { statusCode: 500 })
    )

    const db = makeDb()
    await sendPushNotification({
      database: db,
      actorId: 'https://llun.test/users/test1',
      type: NotificationType.enum.like,
      sourceActor
    })

    expect(db.deletePushSubscription).not.toHaveBeenCalled()
  })
})
