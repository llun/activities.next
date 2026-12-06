import { NextRequest } from 'next/server'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { submitPdsOAuthConsent } from '@/lib/services/pds/oauth/consent'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { POST } from './route'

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
vi.mock('@/lib/services/pds/oauth/consent', () => ({
  submitPdsOAuthConsent: vi.fn()
}))

const call = (headers: Record<string, string> = { Origin: ORIGIN }) =>
  POST(
    new NextRequest(`${ORIGIN}/api/v1/bluesky/hosted/oauth/consent`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        request_uri: 'urn:ietf:params:oauth:request_uri:req-1',
        did: 'did:plc:alice',
        decision: 'allow'
      })
    }),
    { params: Promise.resolve({}) }
  )

describe('/api/v1/bluesky/hosted/oauth/consent', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'alice@social.example' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
    vi.mocked(submitPdsOAuthConsent).mockResolvedValue({
      redirect: 'https://app.example/callback?code=req-1.secret'
    })
  })

  it('answers 401 without a signed-in session', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    const response = await call()
    expect(response.status).toBe(401)
    expect(submitPdsOAuthConsent).not.toHaveBeenCalled()
  })

  it('refuses a cross-site consent before anything runs', async () => {
    const response = await call({ Origin: 'https://evil.example' })
    expect(response.status).toBe(403)
    expect(submitPdsOAuthConsent).not.toHaveBeenCalled()
  })

  it('answers the client redirect for a signed-in same-origin consent', async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      redirect: 'https://app.example/callback?code=req-1.secret'
    })
  })
})
