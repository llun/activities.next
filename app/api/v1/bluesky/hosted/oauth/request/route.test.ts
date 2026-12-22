import { NextRequest } from 'next/server'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getPdsOAuthConsentRequest } from '@/lib/services/pds/oauth/consent'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { GET } from './route'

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
  getPdsOAuthConsentRequest: vi.fn()
}))

const call = () =>
  GET(
    new NextRequest(
      `${ORIGIN}/api/v1/bluesky/hosted/oauth/request?request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Areq-1`
    ),
    { params: Promise.resolve({}) }
  )

describe('/api/v1/bluesky/hosted/oauth/request', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'alice@social.example' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
    vi.mocked(getPdsOAuthConsentRequest).mockResolvedValue({
      client: {
        name: 'Example App',
        clientId: 'https://app.example/client-metadata.json',
        host: 'app.example',
        logoUri: null,
        clientUri: null
      },
      scopes: ['atproto'],
      grantedScopes: ['atproto'],
      spaceTitles: {},
      spaceAuthorities: {},
      accounts: [],
      autoApprove: false
    })
  })

  it('answers 401 without a signed-in session', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    const response = await call()
    expect(response.status).toBe(401)
    expect(getPdsOAuthConsentRequest).not.toHaveBeenCalled()
  })

  it('answers the request for a signed-in session', async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(getPdsOAuthConsentRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestUri: 'urn:ietf:params:oauth:request_uri:req-1'
      })
    )
  })
})
