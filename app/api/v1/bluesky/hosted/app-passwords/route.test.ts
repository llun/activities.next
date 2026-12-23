import { NextRequest } from 'next/server'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { comparePassword } from '@/lib/services/auth/passwordHash'
import { checkPasswordChangeRateLimit } from '@/lib/services/auth/routeRateLimits'
import { PdsHostedAccountInactiveError } from '@/lib/services/pds/errors'
import {
  createHostedAppPassword,
  listHostedAppPasswords,
  revokeHostedAppPassword
} from '@/lib/services/pds/hostedAppPasswords'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { DELETE, GET, POST } from './route'

const ORIGIN = 'https://social.example'
const database = { getBillingSubscription: async () => null }
const actor: {
  id: string
  domain: string
  account: { id: string; email: string; passwordHash: string | null }
} = {
  id: 'actor-a',
  domain: 'social.example',
  account: {
    id: 'account-a',
    email: 'alice@social.example',
    passwordHash: 'stored-hash'
  }
}

vi.mock('@/lib/database', () => ({ getDatabase: () => database }))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfig: () => ({ host: 'social.example' }),
  getBaseURL: () => ORIGIN
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn(),
  getAccountFromSession: vi.fn()
}))
vi.mock('@/lib/services/auth/passwordHash', () => ({
  comparePassword: vi.fn()
}))
vi.mock('@/lib/services/auth/routeRateLimits', () => ({
  checkPasswordChangeRateLimit: vi.fn()
}))
vi.mock('@/lib/services/pds/hostedAppPasswords', () => ({
  listHostedAppPasswords: vi.fn(),
  createHostedAppPassword: vi.fn(),
  revokeHostedAppPassword: vi.fn()
}))

const created = {
  name: 'Phone',
  password: 'abcd-efgh-ijkl-mnop',
  privileged: false,
  createdAt: 1_700_000_000_000,
  pdsUrl: 'https://pds.social.example',
  handle: 'alice.pds.social.example'
}

const signedInAt = (msAgo: number) =>
  vi.mocked(getServerAuthSession).mockResolvedValue({
    user: { email: 'alice@social.example' },
    session: { createdAt: new Date(Date.now() - msAgo) }
  } as never)

const call = (
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
  headers: Record<string, string> = { Origin: ORIGIN }
) =>
  ({ GET, POST, DELETE })[method](
    new NextRequest(`${ORIGIN}/api/v1/bluesky/hosted/app-passwords`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
    { params: Promise.resolve({}) }
  )

describe('/api/v1/bluesky/hosted/app-passwords', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    actor.account.passwordHash = 'stored-hash'
    signedInAt(60 * 60 * 1000)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
    vi.mocked(checkPasswordChangeRateLimit).mockResolvedValue({
      allowed: true
    } as never)
    vi.mocked(comparePassword).mockImplementation(
      async (password) => password === 'right-password'
    )
    vi.mocked(createHostedAppPassword).mockResolvedValue(created)
    vi.mocked(listHostedAppPasswords).mockResolvedValue({ appPasswords: [] })
    vi.mocked(revokeHostedAppPassword).mockResolvedValue({ appPasswords: [] })
  })

  it('sends a signed-out request to sign in', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    const response = await call('GET')
    expect(response.status).toBe(307)
    expect(listHostedAppPasswords).not.toHaveBeenCalled()
  })

  it('refuses a cross-site create or revoke before anything runs', async () => {
    for (const method of ['POST', 'DELETE'] as const) {
      const response = await call(
        method,
        { name: 'Phone', privileged: false },
        { Origin: 'https://evil.example' }
      )
      expect(response.status).toBe(403)
    }
    expect(createHostedAppPassword).not.toHaveBeenCalled()
    expect(revokeHostedAppPassword).not.toHaveBeenCalled()
  })

  it('lists the app passwords', async () => {
    const appPasswords = [
      { name: 'Phone', privileged: true, createdAt: 1, lastUsedAt: null }
    ]
    vi.mocked(listHostedAppPasswords).mockResolvedValue({ appPasswords })
    const response = await call('GET')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ appPasswords })
    expect(listHostedAppPasswords).toHaveBeenCalledWith({ database, actor })
  })

  it('creates with the right current password and answers no-store', async () => {
    const response = await call('POST', {
      name: ' Phone ',
      privileged: true,
      currentPassword: 'right-password'
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual(created)
    expect(createHostedAppPassword).toHaveBeenCalledWith({
      database,
      actor,
      name: 'Phone',
      privileged: true
    })
  })

  it('refuses a missing or wrong current password and keeps the rate limit', async () => {
    const missing = await call('POST', { name: 'Phone', privileged: false })
    expect(missing.status).toBe(403)
    expect((await missing.json()).error).toBe('Current password is required')

    const wrong = await call('POST', {
      name: 'Phone',
      privileged: false,
      currentPassword: 'wrong'
    })
    expect(wrong.status).toBe(403)
    expect((await wrong.json()).error).toBe('Current password is incorrect')

    vi.mocked(checkPasswordChangeRateLimit).mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60
    } as never)
    const limited = await call('POST', {
      name: 'Phone',
      privileged: false,
      currentPassword: 'right-password'
    })
    expect(limited.status).toBe(429)
    expect(createHostedAppPassword).not.toHaveBeenCalled()
  })

  it('lets a profile without a password create within ten minutes of signing in', async () => {
    actor.account.passwordHash = null
    signedInAt(5 * 60 * 1000)
    const response = await call('POST', { name: 'Phone', privileged: false })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(comparePassword).not.toHaveBeenCalled()
  })

  it('does not take a recent sign-in that resolves to another profile', async () => {
    actor.account.passwordHash = null
    signedInAt(5 * 60 * 1000)
    // The guard resolves this profile; the session check then sees another.
    vi.mocked(getActorFromSession)
      .mockResolvedValueOnce(actor as never)
      .mockResolvedValue({ ...actor, id: 'actor-b' } as never)
    const response = await call('POST', { name: 'Phone', privileged: false })
    expect(response.status).toBe(403)
    expect(createHostedAppPassword).not.toHaveBeenCalled()
  })

  it('asks a profile without a password to sign in again after ten minutes', async () => {
    actor.account.passwordHash = null
    signedInAt(11 * 60 * 1000)
    const response = await call('POST', { name: 'Phone', privileged: false })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error:
        'Sign out and sign in again with your passkey, then create the app password.'
    })
    expect(createHostedAppPassword).not.toHaveBeenCalled()
  })

  it('refuses a body without a name or the privilege flag', async () => {
    for (const body of [
      { privileged: false, currentPassword: 'right-password' },
      { name: 'Phone', currentPassword: 'right-password' },
      { name: '  ', privileged: false, currentPassword: 'right-password' }
    ]) {
      expect((await call('POST', body)).status).toBe(400)
    }
    expect(createHostedAppPassword).not.toHaveBeenCalled()
  })

  it('answers the service’s refusal as the card shows it', async () => {
    vi.mocked(createHostedAppPassword).mockRejectedValue(
      new PdsHostedAccountInactiveError(
        'Turn the Bluesky account on before creating an app password.'
      )
    )
    const response = await call('POST', {
      name: 'Phone',
      privileged: false,
      currentPassword: 'right-password'
    })
    expect(response.status).toBe(409)
    expect((await response.json()).error).toBe(
      'Turn the Bluesky account on before creating an app password.'
    )
  })

  it('revokes by name without a password and answers the list', async () => {
    const response = await call('DELETE', { name: 'Phone' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ appPasswords: [] })
    expect(revokeHostedAppPassword).toHaveBeenCalledWith({
      database,
      actor,
      name: 'Phone'
    })
    expect(comparePassword).not.toHaveBeenCalled()
  })
})
