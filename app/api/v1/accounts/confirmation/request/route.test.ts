import { NextRequest } from 'next/server'
import { onTestFinished } from 'vitest'

import { getConfig } from '@/lib/config'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { createInMemoryRateLimitDatabase } from '@/lib/database/testing/inMemoryRateLimit'
import { sendConfirmationEmail } from '@/lib/services/accounts/sendConfirmationEmail'
import {
  EMAIL_CONFIRMATION_ACCOUNT_LIMIT,
  EMAIL_CONFIRMATION_IP_LIMIT,
  resetRouteRateLimitsForTests
} from '@/lib/services/auth/routeRateLimits'

import { CONFIRMATION_REQUEST_MESSAGE, POST as routePost } from './route'

const { afterCallbacks } = vi.hoisted(() => ({
  afterCallbacks: [] as Array<() => unknown>
}))

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return {
    ...actual,
    after: (callback: () => unknown) => {
      afterCallbacks.push(callback)
    }
  }
})

// Answers first, then runs the work the route scheduled after the response,
// as Next does.
const POST = async (req: NextRequest) => {
  const response = await routePost(req, { params: Promise.resolve({}) })
  for (const callback of afterCallbacks.splice(0)) await callback()
  return response
}

vi.mock('@/lib/services/accounts/sendConfirmationEmail', () => ({
  sendConfirmationEmail: vi.fn()
}))

const mockLoggerError = vi.fn()
vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: vi.fn(),
    info: vi.fn()
  }
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn()
}))

const mockDb = {
  ...createInMemoryRateLimitDatabase(),
  getAccountFromEmail: vi.fn(),
  getActorsForAccount: vi.fn()
}
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDb
}))

const pendingAccount = {
  id: 'account-1',
  email: 'ana@example.com',
  verificationCode: 'pending-code',
  emailVerified: false,
  disabledAt: null
}

const request = (body: unknown) =>
  new NextRequest('http://llun.test/api/v1/accounts/confirmation/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })

const expectSameAnswer = async (response: Response) => {
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    message: CONFIRMATION_REQUEST_MESSAGE
  })
}

describe('POST /api/v1/accounts/confirmation/request', () => {
  beforeEach(async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'llun.test',
      email: { serviceFromAddress: 'noreply@llun.test' }
    } as ReturnType<typeof getConfig>)
    vi.mocked(sendConfirmationEmail).mockReset()
    vi.mocked(sendConfirmationEmail).mockResolvedValue(undefined)
    mockDb.getAccountFromEmail.mockReset()
    mockDb.getActorsForAccount.mockReset()
    mockDb.getActorsForAccount.mockResolvedValue([{ domain: 'run.example' }])
    mockLoggerError.mockReset()
    await resetRouteRateLimitsForTests()
  })

  it('re-sends the code the pending account holds, to its own address', async () => {
    mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)

    await expectSameAnswer(await POST(request({ email: ' Ana@Example.com ' })))
    expect(mockDb.getAccountFromEmail).toHaveBeenCalledWith({
      email: 'ana@example.com'
    })
    expect(sendConfirmationEmail).toHaveBeenCalledWith({
      database: mockDb,
      recipient: 'ana@example.com',
      verificationCode: 'pending-code',
      actorDomain: 'run.example'
    })
  })

  it.each([
    ['a shared post', '/@ada/1', '/@ada/1'],
    ['another site', '//evil.example', undefined],
    ['no text', 42, undefined]
  ])(
    'keeps the page to come back to in the link: %s',
    async (_, redirectBack, returnPath) => {
      mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)

      await expectSameAnswer(
        await POST(request({ email: 'ana@example.com', redirectBack }))
      )
      expect(
        vi.mocked(sendConfirmationEmail).mock.calls[0][0].returnPath
      ).toBe(returnPath)
    }
  )

  it('leaves an account that has to pay on the way to the pay page', async () => {
    mockDb.getAccountFromEmail.mockResolvedValue({
      ...pendingAccount,
      approvedAt: null
    })

    await expectSameAnswer(
      await POST(
        request({ email: 'ana@example.com', redirectBack: '/@ada/1' })
      )
    )
    expect(
      vi.mocked(sendConfirmationEmail).mock.calls[0][0].returnPath
    ).toBeUndefined()
  })

  it.each([
    ['no account', null],
    ['a confirmed account', { ...pendingAccount, verificationCode: '' }],
    [
      'an account better-auth already verified',
      { ...pendingAccount, emailVerified: true }
    ],
    ['a disabled account', { ...pendingAccount, disabledAt: 1 }]
  ])('answers the same and sends nothing for %s', async (_, account) => {
    mockDb.getAccountFromEmail.mockResolvedValue(account)

    await expectSameAnswer(await POST(request({ email: 'ana@example.com' })))
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
  })

  it('answers 429 past the per-IP limit, before reading the address', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()
    onTestFinished(() => {
      delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
      resetTrustProxyIpHeadersConfigCacheForTests()
    })
    mockDb.getAccountFromEmail.mockResolvedValue(null)
    const call = (ip: string) =>
      POST(
        new NextRequest(
          'http://llun.test/api/v1/accounts/confirmation/request',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': ip
            },
            body: JSON.stringify({ email: 'ana@example.com' })
          }
        )
      )

    for (let i = 0; i < EMAIL_CONFIRMATION_IP_LIMIT; i++) {
      expect((await call('198.51.100.40')).status).toBe(200)
    }
    const lookups = mockDb.getAccountFromEmail.mock.calls.length

    const limited = await call('198.51.100.40')
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(mockDb.getAccountFromEmail).toHaveBeenCalledTimes(lookups)

    expect((await call('198.51.100.41')).status).toBe(200)
  })

  it('stops sending once the account is over its limit, without saying so', async () => {
    mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)

    for (let i = 0; i < EMAIL_CONFIRMATION_ACCOUNT_LIMIT + 2; i++) {
      await expectSameAnswer(await POST(request({ email: 'ana@example.com' })))
    }
    expect(sendConfirmationEmail).toHaveBeenCalledTimes(
      EMAIL_CONFIRMATION_ACCOUNT_LIMIT
    )
  })

  it('answers before the email is sent, so a pending account is not slower to answer', async () => {
    mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)

    const response = await routePost(request({ email: 'ana@example.com' }), {
      params: Promise.resolve({})
    })
    await expectSameAnswer(response)
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
    expect(afterCallbacks).toHaveLength(1)

    for (const callback of afterCallbacks.splice(0)) await callback()
    expect(sendConfirmationEmail).toHaveBeenCalledTimes(1)
  })

  it('answers the same when delivery fails, and logs it', async () => {
    mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)
    vi.mocked(sendConfirmationEmail).mockRejectedValue(new Error('SMTP down'))

    await expectSameAnswer(await POST(request({ email: 'ana@example.com' })))
    expect(mockLoggerError).toHaveBeenCalled()
  })

  it('sends nothing when the server sends no email', async () => {
    vi.mocked(getConfig).mockReturnValue({
      host: 'llun.test'
    } as ReturnType<typeof getConfig>)
    mockDb.getAccountFromEmail.mockResolvedValue(pendingAccount)

    await expectSameAnswer(await POST(request({ email: 'ana@example.com' })))
    expect(mockDb.getAccountFromEmail).not.toHaveBeenCalled()
    expect(sendConfirmationEmail).not.toHaveBeenCalled()
  })

  it('refuses a body over the cap with 413', async () => {
    const response = await POST(request({ email: 'x'.repeat(64 * 1024) }))
    expect(response.status).toBe(413)
    expect(mockDb.getAccountFromEmail).not.toHaveBeenCalled()
  })

  it.each([['not json'], [{}], [{ email: 'not-an-email' }]])(
    'refuses a malformed body (%j) with 400',
    async (body) => {
      const response = await POST(request(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'Bad Request' })
      expect(sendConfirmationEmail).not.toHaveBeenCalled()
    }
  )
})
