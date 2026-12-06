import { NextRequest } from 'next/server'

import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import {
  getPdsOAuthIssuer,
  isPdsOAuthEnabled
} from '@/lib/services/pds/oauth/gate'

import { GET } from './route'

vi.mock('@/lib/database', () => ({ getDatabase: vi.fn(() => ({})) }))
vi.mock('@/lib/services/pds/oauth/gate', () => ({
  isPdsOAuthEnabled: vi.fn(async () => true),
  getPdsOAuthIssuer: vi.fn(() => 'https://pds.social.example')
}))

const PDS_ENV = JSON.stringify({
  'social.example': {
    enabled: true,
    hostname: 'pds.social.example',
    oauth: true
  }
})

const request = (host: string) =>
  new NextRequest(`https://${host}/.well-known/oauth-protected-resource`, {
    headers: { host }
  })

describe('GET /.well-known/oauth-protected-resource', () => {
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = PDS_ENV
    resetServedDomainsForTests()
    setServedDomainsForTests([])
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(true)
    vi.mocked(getPdsOAuthIssuer).mockReturnValue('https://pds.social.example')
  })

  afterAll(() => {
    resetServedDomainsForTests()
    if (originalPds === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = originalPds
  })

  it('answers the protected resource metadata on a PDS hostname with OAuth on', async () => {
    const response = await GET(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      resource: 'https://pds.social.example',
      authorization_servers: ['https://pds.social.example'],
      scopes_supported: [],
      bearer_methods_supported: ['header'],
      resource_documentation: 'https://atproto.com'
    })
  })

  it('answers 404 when OAuth is off', async () => {
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(false)
    const response = await GET(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(404)
  })

  it('answers 404 on a non-PDS hostname', async () => {
    const response = await GET(request('social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(404)
  })
})
