import { NextRequest } from 'next/server'

import { createInMemoryRateLimitDatabase } from '@/lib/database/testing/inMemoryRateLimit'
import { Database } from '@/lib/database/types'
import { hashPasswordResetCode } from '@/lib/services/auth/passwordResetCode'
import {
  EMAIL_CHANGE_LIMIT,
  resetRouteRateLimitsForTests
} from '@/lib/services/auth/routeRateLimits'
import { isEmailAllowedForAccount } from '@/lib/services/domains/signUpDomain'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { POST } from './route'

vi.mock('@/lib/services/domains/signUpDomain', () => ({
  isEmailAllowedForAccount: vi.fn().mockResolvedValue(true)
}))

const mockBcryptCompare = vi.fn()
vi.mock('bcrypt', () => ({
  __esModule: true,
  default: {
    compare: (...args: unknown[]) => mockBcryptCompare(...args)
  }
}))

const mockGetServerSession = vi.fn()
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

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const mockSendMail = vi.fn()
vi.mock('@/lib/services/email', () => ({
  sendMail: (...args: unknown[]) => mockSendMail(...args)
}))

const mockLoggerError = vi.fn()
vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args)
  }
}))

const mockGetConfig = vi.fn()
vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  buildBaseURL: (host: string) => `https://${host}`,
  getConfig: () => mockGetConfig()
}))

type MockDatabase = Pick<
  Database,
  | 'getAccountFromEmail'
  | 'getActorsForAccount'
  | 'getPaidDomainNames'
  | 'getActorFromId'
  | 'requestEmailChange'
  | 'consumeRateLimit'
  | 'deleteRateLimits'
  | 'getBillingSubscription'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: () => undefined
  })
}))

const account = {
  id: 'account-1',
  email: seedActor1.email,
  defaultActorId: ACTOR1_ID,
  twoFactorEnabled: false,
  emailVerified: true,
  passwordHash: 'password-hash',
  createdAt: Date.now(),
  updatedAt: Date.now()
}

const actor = {
  ...seedActor1,
  id: ACTOR1_ID,
  account,
  followersUrl: `${ACTOR1_ID}/followers`,
  inboxUrl: `${ACTOR1_ID}/inbox`,
  sharedInboxUrl: 'https://llun.test/inbox',
  statusCount: 0,
  lastStatusAt: null,
  createdAt: Date.now(),
  updatedAt: Date.now()
}

describe('POST /api/v1/accounts/email', () => {
  const mockDb: jest.Mocked<
    Omit<MockDatabase, 'consumeRateLimit' | 'deleteRateLimits'>
  > &
    ReturnType<typeof createInMemoryRateLimitDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    ...createInMemoryRateLimitDatabase(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getPaidDomainNames: vi.fn().mockResolvedValue([]),
    getActorFromId: vi.fn(),
    requestEmailChange: vi.fn()
  }

  beforeAll(() => {
    mockDatabase = mockDb
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    await resetRouteRateLimitsForTests()
    mockGetConfig.mockReturnValue({
      host: 'llun.test',
      secretPhase: 'test-secret',
      allowEmails: [],
      allowActorDomains: [],
      email: {
        serviceFromAddress: 'noreply@llun.test'
      }
    })
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    mockSendMail.mockResolvedValue(undefined)
    mockBcryptCompare.mockResolvedValue(true)
    mockDb.getAccountFromEmail.mockResolvedValue(account)
    mockDb.getActorsForAccount.mockResolvedValue([actor])
    mockDb.getActorFromId.mockResolvedValue(actor)
    mockDb.requestEmailChange.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('answers 429 past 5 change requests per account while another account passes', async () => {
    expect(EMAIL_CHANGE_LIMIT).toBe(5)
    const call = () =>
      POST(
        new NextRequest('http://llun.test/api/v1/accounts/email', {
          method: 'POST',
          body: JSON.stringify({
            newEmail: 'new-email@llun.test',
            currentPassword: 'right-password'
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }),
        { params: Promise.resolve({}) }
      )

    for (let i = 0; i < EMAIL_CHANGE_LIMIT; i += 1) {
      expect((await call()).status).toBe(200)
    }

    const limited = await call()
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ error: 'Too many requests' })
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    // Each request sends two mails: the notice to the old address and the
    // verification link to the new one.
    expect(mockSendMail).toHaveBeenCalledTimes(EMAIL_CHANGE_LIMIT * 2)

    const otherAccount = { ...account, id: 'account-2' }
    mockDb.getAccountFromEmail.mockResolvedValue(otherAccount)
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: otherAccount }
    ])
    expect((await call()).status).toBe(200)
  })

  it('returns 400 for invalid JSON body', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: 'not-json',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('returns an internal server error when email change processing fails', async () => {
    mockDb.requestEmailChange.mockRejectedValue(new Error('database failed'))

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: 'Internal Server Error'
    })
    expect(mockDb.requestEmailChange).toHaveBeenCalled()
  })

  it('returns 422 for body failing schema validation', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({ newEmail: 'not-an-email' }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(422)
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('normalizes the requested new email to lowercase before storing it', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'New.Address@LLUN.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(mockDb.requestEmailChange).toHaveBeenCalledWith(
      expect.objectContaining({ newEmail: 'new.address@llun.test' })
    )
  })

  it('sends the verification email to the new address', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    // The verification link goes first, then the notice to the old address.
    expect(mockSendMail).toHaveBeenCalledTimes(2)
    const message = mockSendMail.mock.calls[0][0]
    expect(message.to).toEqual(['new-email@llun.test'])
    expect(message.subject).toBe('Verify your new email address')
    // The code is generated inside the route, so match the link shape rather
    // than a fixed value.
    expect(message.content.html).toMatch(
      /href="https:\/\/llun\.test\/account\/verify-email\?code=[^"]+"/
    )
    expect(message.content.text).toContain(
      'https://llun.test/account/verify-email?code='
    )
  })

  it('notifies the old address with the new one masked', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    const notice = mockSendMail.mock.calls[1][0]
    expect(notice.to).toEqual([seedActor1.email])
    expect(notice.subject).toBe('An email change was requested')
    expect(notice.content.text).toContain('n***@llun.test')
    expect(notice.content.text).not.toContain('new-email@llun.test')
  })

  it('stores only the HMAC of the code, never the raw code from the link', async () => {
    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    const stored = mockDb.requestEmailChange.mock.calls[0][0].emailChangeCode
    const link = mockSendMail.mock.calls[0][0].content.text as string
    const raw = /code=([^\s]+)/.exec(link)?.[1]
    expect(raw).toBeTruthy()
    expect(stored).not.toBe(raw)
    expect(stored).toBe(hashPasswordResetCode(raw as string))
  })

  it('requires the current password when the account has one', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, passwordHash: 'password-hash' } }
    ])

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({ newEmail: 'new-email@llun.test' }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Current password is required'
    })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
    expect(mockSendMail).not.toHaveBeenCalled()
  })

  it('rejects an incorrect current password', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, passwordHash: 'password-hash' } }
    ])
    mockBcryptCompare.mockResolvedValue(false)

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'wrong-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Current password is incorrect'
    })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('refuses an address the server does not let sign in', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, passwordHash: 'password-hash' } }
    ])
    mockBcryptCompare.mockResolvedValue(true)
    vi.mocked(isEmailAllowedForAccount).mockImplementation(
      async (_database, email) => email !== 'new-email@llun.test'
    )

    const response = await POST(
      new NextRequest('http://llun.test/api/v1/accounts/email', {
        method: 'POST',
        body: JSON.stringify({
          newEmail: 'new-email@llun.test',
          currentPassword: 'right-password'
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://llun.test'
        }
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'Email is not allowed on this server'
    })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
    vi.mocked(isEmailAllowedForAccount).mockResolvedValue(true)
  })

  it('accepts the change with the correct current password', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, passwordHash: 'password-hash' } }
    ])
    mockBcryptCompare.mockResolvedValue(true)

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(mockBcryptCompare).toHaveBeenCalledWith(
      'right-password',
      'password-hash'
    )
    expect(mockDb.requestEmailChange).toHaveBeenCalled()
  })

  it('refuses an account without a password and points it at the reset flow', async () => {
    // A passkey/OAuth-only account has no password to prove, so the new
    // mailbox alone would confirm the change: refuse it instead.
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, passwordHash: null } }
    ])

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error:
        'Set a password before changing your email address. Use "Forgot password" to set one; the link is sent to your current address.'
    })
    expect(mockBcryptCompare).not.toHaveBeenCalled()
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
    expect(mockSendMail).not.toHaveBeenCalled()
  })

  it('returns 409 and sends no mail when the password changed mid-request', async () => {
    // The write is a compare-and-swap on the verified hash: a reset that
    // landed in between makes it match nothing.
    mockDb.requestEmailChange.mockResolvedValue(false)

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error:
        'Your password changed while this request was in progress. Please try again.'
    })
    expect(mockSendMail).not.toHaveBeenCalled()
  })

  // The link opens on the account's actor domain when auth trusts that host
  // (the primary host or an ACTIVITIES_TRUSTED_HOSTS entry), and on the
  // primary host otherwise, so a stored actor domain cannot point it elsewhere.
  it.each([
    {
      description: 'a trusted host',
      actorDomain: 'actors.example',
      expected: 'https://actors.example/account/verify-email?code='
    },
    {
      description: 'a domain auth does not trust',
      actorDomain: 'remote.example',
      expected: 'https://llun.test/account/verify-email?code='
    }
  ])(
    'links the verification for an actor on $description',
    async ({ actorDomain, expected }) => {
      mockGetConfig.mockReturnValue({
        host: 'llun.test',
        secretPhase: 'test-secret',
        trustedHosts: ['actors.example'],
        allowEmails: [],
        email: {
          serviceFromAddress: 'noreply@llun.test'
        }
      })
      const secondDomainActor = {
        ...actor,
        id: `https://${actorDomain}/users/${seedActor1.username}`,
        domain: actorDomain
      }
      mockDb.getActorsForAccount.mockResolvedValue([secondDomainActor])
      mockDb.getActorFromId.mockResolvedValue(secondDomainActor)

      const request = new NextRequest(
        'http://llun.test/api/v1/accounts/email',
        {
          method: 'POST',
          body: JSON.stringify({
            newEmail: 'new-email@llun.test',
            currentPassword: 'right-password'
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(200)
      // The notice to the old address is first; the verification link second.
      expect(mockSendMail.mock.calls[0][0].content.text).toContain(expected)
    }
  )

  it.each(['development', 'production'])(
    'returns a configuration error without storing a pending change when email is disabled in %s',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv)
      mockGetConfig.mockReturnValue({
        host: 'llun.test',
        allowEmails: [],
        allowActorDomains: [],
        email: undefined
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/accounts/email',
        {
          method: 'POST',
          body: JSON.stringify({
            newEmail: 'new-email@llun.test',
            currentPassword: 'right-password'
          }),
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(500)
      await expect(response.json()).resolves.toEqual({
        error: 'Email service not configured. Please contact administrator.'
      })
      expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
      expect(mockSendMail).not.toHaveBeenCalled()
    }
  )

  it('returns an error and logs the delivery failure after storing a pending change', async () => {
    const deliveryError = new Error('SMTP failure')
    // The verification link is sent first and fails, so the old address is
    // never told a link went out.
    mockSendMail.mockRejectedValueOnce(deliveryError)

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: 'Failed to send verification email'
    })
    expect(mockDb.requestEmailChange).toHaveBeenCalledTimes(1)
    expect(mockSendMail).toHaveBeenCalledTimes(1)
    expect(mockSendMail.mock.calls[0][0].to).toEqual(['new-email@llun.test'])
    expect(mockLoggerError).toHaveBeenCalledWith({
      message: 'Failed to send email change verification email',
      accountId: account.id,
      newEmail: 'new-email@llun.test',
      err: deliveryError
    })
  })

  it('still sends the verification link when the old-address notice fails', async () => {
    const noticeError = new Error('SMTP failure')
    mockSendMail
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(noticeError)

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(mockSendMail).toHaveBeenCalledTimes(2)
    expect(mockLoggerError).toHaveBeenCalledWith({
      message: 'Failed to send email change notice to the old address',
      accountId: account.id,
      err: noticeError
    })
  })

  it('rejects changing to a differently-cased address owned by another account', async () => {
    // The session resolves to account-1; the requested new address (once
    // normalized) already belongs to account-2, so the change is rejected.
    mockDb.getAccountFromEmail.mockImplementation(
      async ({ email }: { email: string }) =>
        email.toLowerCase() === seedActor1.email.toLowerCase()
          ? account
          : { ...account, id: 'account-2', email: email.toLowerCase() }
    )

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'Taken@LLUN.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Email already in use'
    })
    expect(mockDb.getAccountFromEmail).toHaveBeenCalledWith({
      email: 'taken@llun.test'
    })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('returns 403 when actor is suspended', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, suspendedAt: Date.now() }
    ])

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('returns 403 when account is disabled', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      { ...actor, account: { ...account, disabledAt: Date.now() } }
    ])

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })

  it('returns 403 when account confirmation is pending', async () => {
    mockDb.getActorsForAccount.mockResolvedValue([
      {
        ...actor,
        account: {
          ...account,
          verificationCode: 'pending-code',
          emailVerified: false
        }
      }
    ])

    const request = new NextRequest('http://llun.test/api/v1/accounts/email', {
      method: 'POST',
      body: JSON.stringify({
        newEmail: 'new-email@llun.test',
        currentPassword: 'right-password'
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })

    const response = await POST(request, { params: Promise.resolve({}) })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' })
    expect(mockDb.requestEmailChange).not.toHaveBeenCalled()
  })
})
