import { NextRequest } from 'next/server'

import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { createInMemoryRateLimitDatabase } from '@/lib/database/testing/inMemoryRateLimit'
import { Database } from '@/lib/database/types'
import { PASSWORD_RESET_REQUEST_COOLDOWN_MS } from '@/lib/services/auth/passwordResetCode'
import {
  PASSWORD_RESET_LIMIT,
  resetRouteRateLimitsForTests
} from '@/lib/services/auth/routeRateLimits'
import type { Actor } from '@/lib/types/domain/actor'

import { POST as routePost } from './route'

const POST = (req: NextRequest, _context?: unknown) =>
  routePost(req, { params: Promise.resolve({}) })

const mockSendMail = vi.fn()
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

vi.mock('@/lib/services/email', () => ({
  sendMail: (...args: unknown[]) => mockSendMail(...args)
}))

const mockLoggerError = vi.fn()
const mockLoggerWarn = vi.fn()
const mockLoggerInfo = vi.fn()
vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    info: (...args: unknown[]) => mockLoggerInfo(...args)
  }
}))

// This local factory shadows the global @/lib/config mock, so it has to supply
// every export the code under test reaches — including getBaseURL, which the
// shared email layout uses to build absolute links. Omitting it does not fail
// loudly: the route catches email errors, so a template that throws is
// indistinguishable from a delivery failure, and the "email sending fails"
// tests below would pass without sendMail ever being reached.
vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  buildBaseURL: (host: string) => `https://${host}`,
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    secretPhase: 'test-secret-phase',
    email: {
      serviceFromAddress: 'noreply@llun.test'
    }
  })
}))

type MockDatabase = Pick<
  Database,
  | 'getAccountFromEmail'
  | 'getActorsForAccount'
  | 'getPaidDomainNames'
  | 'requestPasswordReset'
  | 'consumeRateLimit'
  | 'deleteRateLimits'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

describe('POST /api/v1/accounts/password/reset/request', () => {
  const mockDb: jest.Mocked<
    Omit<MockDatabase, 'consumeRateLimit' | 'deleteRateLimits'>
  > &
    ReturnType<typeof createInMemoryRateLimitDatabase> = {
    ...createInMemoryRateLimitDatabase(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getPaidDomainNames: vi.fn(),
    requestPasswordReset: vi.fn()
  }
  const buildRequest = (body: unknown) =>
    new NextRequest('http://llun.test/api/v1/accounts/password/reset/request', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://client.llun.test'
      }
    })

  const buildRawRequest = (body: string) =>
    new NextRequest('http://llun.test/api/v1/accounts/password/reset/request', {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://client.llun.test'
      }
    })

  beforeAll(() => {
    mockDatabase = mockDb
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    await resetRouteRateLimitsForTests()
    mockSendMail.mockResolvedValue(undefined)
    mockDb.getAccountFromEmail.mockResolvedValue({
      id: 'account-1',
      email: 'test@llun.test',
      passwordResetCode: 'existing-reset-code',
      passwordResetCodeExpiresAt: Date.now() + 60_000,
      twoFactorEnabled: false,
      emailVerified: true,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    mockDb.requestPasswordReset.mockResolvedValue(true)
    mockDb.getPaidDomainNames.mockResolvedValue([])
    mockDb.getActorsForAccount.mockResolvedValue([])
  })

  afterEach(async () => {
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    resetTrustProxyIpHeadersConfigCacheForTests()
    await resetRouteRateLimitsForTests()
  })

  it('answers 429 past 25 requests per trusted client IP while another IP passes', async () => {
    expect(PASSWORD_RESET_LIMIT).toBe(25)
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()

    const call = (ip: string) =>
      POST(
        new NextRequest(
          'http://llun.test/api/v1/accounts/password/reset/request',
          {
            method: 'POST',
            body: JSON.stringify({ email: 'test@llun.test' }),
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://client.llun.test',
              'x-forwarded-for': ip
            }
          }
        )
      )

    for (let i = 0; i < PASSWORD_RESET_LIMIT; i += 1) {
      expect((await call('198.51.100.30')).status).toBe(200)
    }

    const limited = await call('198.51.100.30')
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ error: 'Too many requests' })
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(limited.headers.get('access-control-allow-origin')).toBe(
      'https://client.llun.test'
    )
    expect(mockSendMail).toHaveBeenCalledTimes(PASSWORD_RESET_LIMIT)

    expect((await call('198.51.100.31')).status).toBe(200)
  })

  it('sends the reset email with a link to the reset page', async () => {
    const response = await POST(buildRequest({ email: 'test@llun.test' }))

    expect(response.status).toBe(200)
    expect(mockSendMail).toHaveBeenCalledTimes(1)
    const message = mockSendMail.mock.calls[0][0]
    expect(message.to).toEqual(['test@llun.test'])
    expect(message.subject).toBe('Reset your password')
    // The code is generated inside the route, so match the link shape rather
    // than a fixed value.
    expect(message.content.html).toMatch(
      /href="https:\/\/llun\.test\/auth\/reset-password\?code=[^"]+"/
    )
    expect(message.content.text).toContain(
      'https://llun.test/auth/reset-password?code='
    )
  })

  it('names the domain the request came in on', async () => {
    const { setServedDomainsForTests, resetServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests(['run.llun.test'])
    try {
      const response = await POST(
        new NextRequest(
          'http://run.llun.test/api/v1/accounts/password/reset/request',
          {
            method: 'POST',
            body: JSON.stringify({ email: 'test@llun.test' }),
            headers: {
              'Content-Type': 'application/json',
              Host: 'run.llun.test',
              Origin: 'https://client.llun.test'
            }
          }
        )
      )

      expect(response.status).toBe(200)
      const message = mockSendMail.mock.calls[0][0]
      expect(message.from).toEqual({
        name: 'run.llun.test name',
        email: 'noreply@llun.test'
      })
      expect(message.content.html).toContain('>run.llun.test name</td>')
      expect(message.content.text).toContain(
        'https://run.llun.test/auth/reset-password?code='
      )
    } finally {
      resetServedDomainsForTests()
    }
  })

  describe('with a paid domain', () => {
    const requestOn = (host: string) =>
      POST(
        new NextRequest(
          `http://${host}/api/v1/accounts/password/reset/request`,
          {
            method: 'POST',
            body: JSON.stringify({ email: 'test@llun.test' }),
            headers: {
              'Content-Type': 'application/json',
              Host: host,
              Origin: 'https://client.llun.test'
            }
          }
        )
      )

    it.each([
      ['a member of the paid domain on it', 'paid.test', 'paid.test', 1],
      [
        'a member of the paid domain on the primary',
        'paid.test',
        'llun.test',
        0
      ],
      [
        'a member of the primary on the paid domain',
        'llun.test',
        'paid.test',
        0
      ],
      ['a member of the primary on it', 'llun.test', 'llun.test', 1],
      ['an old account without a profile on the primary', null, 'llun.test', 1],
      ['an old account without a profile elsewhere', null, 'paid.test', 0]
    ])('mails %s only on their side', async (_, domain, host, mails) => {
      const { setServedDomainsForTests, resetServedDomainsForTests } =
        await import('@/lib/services/domains/servedDomainSnapshot')
      setServedDomainsForTests(['paid.test'])
      mockDb.getPaidDomainNames.mockResolvedValue(['paid.test'])
      mockDb.getActorsForAccount.mockResolvedValue(
        domain ? [{ domain } as Actor] : []
      )
      try {
        const response = await requestOn(host)
        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toMatchObject({ success: true })
        expect(mockSendMail).toHaveBeenCalledTimes(mails)
        expect(mockDb.requestPasswordReset).toHaveBeenCalledTimes(mails)
      } finally {
        resetServedDomainsForTests()
      }
    })
  })

  // The endpoint is public: without a cooldown anyone can mail-bomb an
  // address and keep rotating the code, invalidating every link the owner
  // was sent. The database applies the cooldown atomically (pinned in
  // lib/database/domains/account/account.test.ts); the route must ask for it and, when no
  // code is issued, send nothing while answering exactly as it always does.
  it('sends no email and answers the generic success inside the cooldown', async () => {
    mockDb.requestPasswordReset.mockResolvedValue(false)

    const response = await POST(buildRequest({ email: 'test@llun.test' }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      message:
        'If an account exists for that email, a password reset link has been sent.'
    })
    expect(mockDb.requestPasswordReset).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'test@llun.test',
        cooldownMs: PASSWORD_RESET_REQUEST_COOLDOWN_MS
      })
    )
    expect(mockSendMail).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  it('returns uniform success and restores the reset code when email sending fails', async () => {
    const deliveryError = new Error('mail failed')
    mockSendMail.mockRejectedValue(deliveryError)
    const previousExpiresAt = Date.now() + 60_000
    mockDb.getAccountFromEmail.mockResolvedValue({
      id: 'account-1',
      email: 'test@llun.test',
      passwordResetCode: 'existing-reset-code',
      passwordResetCodeExpiresAt: previousExpiresAt,
      twoFactorEnabled: false,
      emailVerified: true,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })

    const request = buildRequest({ email: 'test@llun.test' })

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toEqual({
      success: true,
      message:
        'If an account exists for that email, a password reset link has been sent.'
    })
    expect(mockDb.requestPasswordReset).toHaveBeenCalledTimes(2)
    expect(mockDb.requestPasswordReset).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        email: 'test@llun.test',
        passwordResetCode: expect.not.stringMatching('existing-reset-code')
      })
    )
    expect(mockDb.requestPasswordReset).toHaveBeenNthCalledWith(2, {
      email: 'test@llun.test',
      passwordResetCode: 'existing-reset-code',
      expiresAt: previousExpiresAt
    })
    expect(mockLoggerError).toHaveBeenCalledWith(
      { email: 'test@llun.test', err: deliveryError },
      'Failed to send password reset email'
    )
  })

  it('returns an error when email sending fails and reset code restoration returns false', async () => {
    mockSendMail.mockRejectedValue(new Error('mail failed'))
    mockDb.requestPasswordReset.mockResolvedValueOnce(true)
    mockDb.requestPasswordReset.mockResolvedValueOnce(false)

    const request = buildRequest({ email: 'test@llun.test' })

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(500)
    expect(data).toEqual({ error: 'Internal Server Error' })
    expect(mockDb.requestPasswordReset).toHaveBeenCalledTimes(2)
  })

  it('returns an error when email sending fails and reset code restoration rejects', async () => {
    mockSendMail.mockRejectedValue(new Error('mail failed'))
    mockDb.requestPasswordReset.mockResolvedValueOnce(true)
    mockDb.requestPasswordReset.mockRejectedValueOnce(
      new Error('restore failed')
    )

    const request = buildRequest({ email: 'test@llun.test' })

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(500)
    expect(data).toEqual({ error: 'Internal Server Error' })
    expect(mockDb.requestPasswordReset).toHaveBeenCalledTimes(2)
  })

  it('returns a CORS-aware bad request response for schema-invalid request bodies', async () => {
    const request = buildRequest({ email: 'not-an-email' })

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data).toEqual({ error: 'Bad Request' })
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://client.llun.test'
    )
    expect(mockLoggerError).not.toHaveBeenCalled()
    expect(mockDb.getAccountFromEmail).not.toHaveBeenCalled()
    expect(mockDb.requestPasswordReset).not.toHaveBeenCalled()
  })

  it('refuses a body over the cap with 413', async () => {
    const response = await POST(buildRawRequest('x'.repeat(64 * 1024 + 1)), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(413)
    expect(mockDb.getAccountFromEmail).not.toHaveBeenCalled()
  })

  it('returns a CORS-aware bad request response for malformed JSON bodies', async () => {
    const request = buildRawRequest('{')

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data).toEqual({ error: 'Bad Request' })
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://client.llun.test'
    )
    expect(mockLoggerError).not.toHaveBeenCalled()
    expect(mockDb.getAccountFromEmail).not.toHaveBeenCalled()
    expect(mockDb.requestPasswordReset).not.toHaveBeenCalled()
  })

  it('returns a CORS-aware internal error response for account lookup failures', async () => {
    mockDb.getAccountFromEmail.mockRejectedValue(new Error('database failed'))

    const request = buildRequest({ email: 'test@llun.test' })

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(500)
    expect(data).toEqual({ error: 'Internal Server Error' })
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://client.llun.test'
    )
    expect(mockLoggerError).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      'Failed to request password reset'
    )
    expect(mockDb.requestPasswordReset).not.toHaveBeenCalled()
    expect(mockSendMail).not.toHaveBeenCalled()
  })
})
