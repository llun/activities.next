import { Database } from '@/lib/database/types'
import { NotificationType } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'

import { shouldSendEmailForNotification } from './emailNotificationSettings'
import { sendPushNotification } from './pushNotification'
import { shouldSendPushForNotification } from './pushNotificationSettings'
import { sendNotificationAlerts } from './sendNotificationAlerts'

const mockLoggerError = vi.fn()
const mockLoggerWarn = vi.fn()
// The visited or recipient domain's identity: another domain is named after
// itself, a missing host is the primary.
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  resolveDomainIdentity: vi.fn(
    async (_database: unknown, host?: string | null) => ({
      domain: host || 'llun.test',
      source: host ? 'database' : 'primary',
      name: host ? `${host} name` : 'Main name',
      description: '',
      contactEmail: '',
      termsOfService: null,
      privacyPolicy: null
    })
  )
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: (...args: unknown[]) => mockLoggerWarn(...args)
  }
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn()
}))
const { getConfig } = await vi.importMock<{ getConfig: jest.Mock }>(
  '@/lib/config'
)

vi.mock('./pushNotification', async () => ({
  sendPushNotification: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('./pushNotificationSettings', async () => ({
  shouldSendPushForNotification: vi.fn().mockResolvedValue(true)
}))

vi.mock('./emailNotificationSettings', async () => ({
  shouldSendEmailForNotification: vi.fn().mockResolvedValue(true)
}))

vi.mock('@/lib/services/email', async () => ({
  sendMail: vi.fn().mockResolvedValue(undefined)
}))
const { sendMail } = await vi.importMock<{ sendMail: jest.Mock }>(
  '@/lib/services/email'
)

const mockSendPush = sendPushNotification as jest.MockedFunction<
  typeof sendPushNotification
>
const mockShouldSendPush = shouldSendPushForNotification as jest.MockedFunction<
  typeof shouldSendPushForNotification
>
const mockShouldSendEmail =
  shouldSendEmailForNotification as jest.MockedFunction<
    typeof shouldSendEmailForNotification
  >

const sourceActor = {
  id: 'https://llun.test/users/source',
  username: 'source',
  name: 'Source User'
} as Actor

const makeDb = (overrides: Partial<jest.Mocked<Database>> = {}) =>
  ({
    getActorFromId: vi.fn().mockResolvedValue(sourceActor),
    ...overrides
  }) as unknown as Database

const baseConfig = { host: 'llun.test' }
const emailConfig = {
  ...baseConfig,
  email: { serviceFromAddress: 'noreply@llun.test' }
}

// Wait for fire-and-forget promise chains
const flushPromises = () =>
  new Promise<void>((resolve) => setImmediate(resolve))

describe('sendNotificationAlerts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getConfig.mockReturnValue(emailConfig)
    mockShouldSendPush.mockReset().mockResolvedValue(true)
    mockShouldSendEmail.mockReset().mockResolvedValue(true)
  })

  it('does nothing when events array is empty', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: []
    })
    await flushPromises()

    expect(db.getActorFromId).not.toHaveBeenCalled()
    expect(mockSendPush).not.toHaveBeenCalled()
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('sends push notification for the first event only', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      statusId: 'status1',
      events: [
        { type: NotificationType.enum.reply },
        { type: NotificationType.enum.mention }
      ]
    })
    await flushPromises()

    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(mockSendPush).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'actor1',
        type: NotificationType.enum.reply,
        sourceActor,
        statusId: 'status1'
      })
    )
  })

  it('forwards the event notificationId to the push sender', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      statusId: 'status1',
      events: [
        { type: NotificationType.enum.reply, notificationId: 'notification-1' }
      ]
    })
    await flushPromises()

    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(mockSendPush).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'actor1',
        type: NotificationType.enum.reply,
        notificationId: 'notification-1'
      })
    )
  })

  it('uses provided sourceActor without DB fetch', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      sourceActor,
      events: [{ type: NotificationType.enum.like }]
    })
    await flushPromises()

    expect(db.getActorFromId).not.toHaveBeenCalled()
    expect(mockSendPush).toHaveBeenCalledTimes(1)
  })

  it('fetches sourceActor from DB when not provided', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [{ type: NotificationType.enum.follow }]
    })
    await flushPromises()

    expect(db.getActorFromId).toHaveBeenCalledWith({ id: 'source1' })
    expect(mockSendPush).toHaveBeenCalledTimes(1)
  })

  it('sends email for events with emailContent', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'You were mentioned',
            text: 'Hello text',
            html: '<p>Hello html</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(mockShouldSendEmail).toHaveBeenCalledWith(
      db,
      'actor1',
      NotificationType.enum.mention
    )
    expect(sendMail).toHaveBeenCalledWith({
      from: 'noreply@llun.test',
      to: ['user@example.com'],
      subject: 'You were mentioned',
      content: { text: 'Hello text', html: '<p>Hello html</p>' }
    })
  })

  it.each([
    ['an address nobody has confirmed', false, 0],
    ['a confirmed address', true, 1]
  ])('sends to %s: %s', async (_, emailVerified, mails) => {
    const db = {
      ...makeDb(),
      getActorFromId: vi.fn().mockResolvedValue({
        id: 'actor1',
        domain: 'llun.test',
        account: { verificationCode: 'code', emailVerified }
      })
    } as unknown as Database
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      sourceActor,
      events: [
        {
          type: NotificationType.enum.follow_request,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Follow request',
            text: 'text',
            html: '<p>html</p>'
          }
        }
      ]
    })
    await flushPromises()
    expect(sendMail).toHaveBeenCalledTimes(mails)
  })

  it('sends under the name of the recipient actor’s domain', async () => {
    const { setServedDomainsForTests, resetServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests(['run.llun.test'])
    try {
      const db = makeDb({
        getActorFromId: vi.fn().mockResolvedValue({
          ...sourceActor,
          domain: 'run.llun.test'
        })
      })
      sendNotificationAlerts({
        database: db,
        actorId: 'actor1',
        sourceActorId: 'source1',
        events: [
          {
            type: NotificationType.enum.mention,
            emailContent: {
              recipientEmail: 'user@example.com',
              subject: 'You were mentioned',
              text: 'Hello text',
              html: '<p>Hello html</p>'
            }
          }
        ]
      })
      await flushPromises()

      expect(db.getActorFromId).toHaveBeenCalledWith({ id: 'actor1' })
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: { name: 'run.llun.test name', email: 'noreply@llun.test' }
        })
      )
    } finally {
      resetServedDomainsForTests()
    }
  })

  it.each([
    ['no domain is paid', vi.fn().mockResolvedValue([]), 1],
    ['a domain is paid', vi.fn().mockResolvedValue(['paid.test']), 0],
    ['nobody can say', vi.fn().mockRejectedValue(new Error('down')), 0]
  ])(
    'without a recipient lookup, sends as the primary only when %s',
    async (_, getPaidDomainNames, mails) => {
      const db = makeDb({
        getActorFromId: vi.fn().mockRejectedValue(new Error('down')),
        getPaidDomainNames
      })
      sendNotificationAlerts({
        database: db,
        actorId: 'actor1',
        sourceActorId: 'source1',
        sourceActor,
        events: [
          {
            type: NotificationType.enum.reply,
            emailContent: {
              recipientEmail: 'user@example.com',
              subject: 'Reply',
              text: 'Reply text',
              html: '<p>Reply</p>'
            }
          }
        ]
      })
      await flushPromises()
      await flushPromises()

      expect(sendMail).toHaveBeenCalledTimes(mails)
      if (mails) {
        expect(sendMail).toHaveBeenCalledWith(
          expect.objectContaining({ from: 'noreply@llun.test' })
        )
        expect(mockLoggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('using primary')
          })
        )
      }
      expect(mockLoggerError).toHaveBeenCalledTimes(mails ? 0 : 1)
    }
  )

  it('skips email when emailContent is not provided', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [{ type: NotificationType.enum.reply }]
    })
    await flushPromises()

    expect(sendMail).not.toHaveBeenCalled()
  })

  it('skips email when email is not configured', async () => {
    getConfig.mockReturnValue(baseConfig)
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Sub',
            text: 'Txt',
            html: '<p>Html</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(sendMail).not.toHaveBeenCalled()
  })

  it('renders an email only when the recipient settings send it', async () => {
    const render = vi.fn().mockResolvedValue({
      recipientEmail: 'user@example.com',
      subject: 'New post',
      text: 'Txt',
      html: '<p>Html</p>'
    })
    const send = (shouldSend: boolean) => {
      mockShouldSendEmail.mockResolvedValueOnce(shouldSend)
      sendNotificationAlerts({
        database: makeDb(),
        actorId: 'actor1',
        sourceActorId: 'source1',
        events: [
          { type: NotificationType.enum.status, renderEmailContent: render }
        ]
      })
    }

    send(false)
    await flushPromises()
    expect(render).not.toHaveBeenCalled()
    expect(sendMail).not.toHaveBeenCalled()

    send(true)
    await flushPromises()
    expect(render).toHaveBeenCalledTimes(1)
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['user@example.com'], subject: 'New post' })
    )
  })

  it('skips email when user setting disables it', async () => {
    mockShouldSendEmail.mockResolvedValueOnce(false)
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Sub',
            text: 'Txt',
            html: '<p>Html</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(sendMail).not.toHaveBeenCalled()
  })

  it('logs a normalized email delivery failure without rejecting the caller', async () => {
    mockShouldSendPush.mockResolvedValueOnce(false)
    const deliveryError = new Error('SMTP failure')
    sendMail.mockRejectedValueOnce(deliveryError)
    const db = makeDb()

    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Mentioned',
            text: 'text',
            html: '<p>html</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).toHaveBeenCalledWith({
      message: `Failed to send ${NotificationType.enum.mention} notification email`,
      err: deliveryError
    })
  })

  it('logs a normalized push delivery failure without rejecting the caller', async () => {
    const deliveryError = new Error('push failed')
    mockSendPush.mockRejectedValueOnce(deliveryError)
    const db = makeDb()

    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [{ type: NotificationType.enum.like }]
    })
    await flushPromises()

    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).toHaveBeenCalledWith({
      message: 'Failed to send push notification',
      err: deliveryError
    })
  })

  it('sends push + email together for a single event', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      statusId: 'status1',
      events: [
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Mentioned',
            text: 'text',
            html: '<p>html</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('sends one push and multiple emails for multiple events with emailContent', async () => {
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        {
          type: NotificationType.enum.reply,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Reply',
            text: 'reply text',
            html: '<p>reply</p>'
          }
        },
        {
          type: NotificationType.enum.mention,
          emailContent: {
            recipientEmail: 'user@example.com',
            subject: 'Mention',
            text: 'mention text',
            html: '<p>mention</p>'
          }
        }
      ]
    })
    await flushPromises()

    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(mockSendPush).toHaveBeenCalledWith(
      expect.objectContaining({ type: NotificationType.enum.reply })
    )
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  it('skips push when sourceActor is not found', async () => {
    const db = makeDb({
      getActorFromId: vi.fn().mockResolvedValue(undefined)
    } as never)
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [{ type: NotificationType.enum.like }]
    })
    await flushPromises()

    expect(mockSendPush).not.toHaveBeenCalled()
  })

  it('falls back to next event when first event push is disabled', async () => {
    // User disabled reply push but enabled mention push
    mockShouldSendPush
      .mockResolvedValueOnce(false) // reply → disabled
      .mockResolvedValueOnce(true) // mention → enabled
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      statusId: 'status1',
      events: [
        { type: NotificationType.enum.reply },
        { type: NotificationType.enum.mention }
      ]
    })
    await flushPromises()

    expect(mockShouldSendPush).toHaveBeenCalledTimes(2)
    expect(mockSendPush).toHaveBeenCalledTimes(1)
    expect(mockSendPush).toHaveBeenCalledWith(
      expect.objectContaining({ type: NotificationType.enum.mention })
    )
  })

  it('sends no push when all event types are disabled', async () => {
    mockShouldSendPush.mockResolvedValue(false)
    const db = makeDb()
    sendNotificationAlerts({
      database: db,
      actorId: 'actor1',
      sourceActorId: 'source1',
      events: [
        { type: NotificationType.enum.reply },
        { type: NotificationType.enum.mention }
      ]
    })
    await flushPromises()

    expect(mockSendPush).not.toHaveBeenCalled()
  })
})
