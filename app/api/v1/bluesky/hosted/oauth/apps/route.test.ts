import { NextRequest } from 'next/server'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  listHostedOAuthApps,
  signOutHostedOAuthApp
} from '@/lib/services/pds/oauth/hostedApps'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { DELETE, GET } from './route'

const ORIGIN = 'https://social.example'
const database = {}
const actor = { id: 'actor-a', domain: 'social.example' }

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
vi.mock('@/lib/services/pds/oauth/hostedApps', () => ({
  listHostedOAuthApps: vi.fn(),
  signOutHostedOAuthApp: vi.fn()
}))

const call = (
  method: 'GET' | 'DELETE',
  body?: unknown,
  headers: Record<string, string> = { Origin: ORIGIN }
) =>
  ({ GET, DELETE })[method](
    new NextRequest(`${ORIGIN}/api/v1/bluesky/hosted/oauth/apps`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
    { params: Promise.resolve({}) }
  )

describe('/api/v1/bluesky/hosted/oauth/apps', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'alice@social.example' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
    vi.mocked(listHostedOAuthApps).mockResolvedValue({ apps: [] })
    vi.mocked(signOutHostedOAuthApp).mockResolvedValue({})
  })

  it('sends a signed-out request to sign in', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    const response = await call('GET')
    expect(response.status).toBe(307)
    expect(listHostedOAuthApps).not.toHaveBeenCalled()
  })

  it('refuses a cross-site sign out before anything runs', async () => {
    const response = await call(
      'DELETE',
      { clientId: 'https://a.example/c.json' },
      { Origin: 'https://evil.example' }
    )
    expect(response.status).toBe(403)
    expect(signOutHostedOAuthApp).not.toHaveBeenCalled()
  })

  it('lists the apps for the current actor', async () => {
    const apps = [
      {
        clientId: 'https://a.example/c.json',
        name: 'A',
        host: 'a.example',
        allowedAt: 1
      }
    ]
    vi.mocked(listHostedOAuthApps).mockResolvedValue({ apps })
    const response = await call('GET')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ apps })
    expect(listHostedOAuthApps).toHaveBeenCalledWith({ database, actor })
  })

  it('refuses a sign out without a client id', async () => {
    for (const body of [{}, { clientId: '' }, { clientId: 5 }]) {
      expect((await call('DELETE', body)).status).toBe(400)
    }
    expect((await call('DELETE')).status).toBe(400)
    expect(signOutHostedOAuthApp).not.toHaveBeenCalled()
  })

  it('signs the app out for the current actor', async () => {
    const response = await call('DELETE', {
      clientId: 'https://a.example/c.json'
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({})
    expect(signOutHostedOAuthApp).toHaveBeenCalledWith({
      database,
      actor,
      clientId: 'https://a.example/c.json'
    })
  })
})
