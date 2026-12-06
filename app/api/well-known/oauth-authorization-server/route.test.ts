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
  new NextRequest(`https://${host}/.well-known/oauth-authorization-server`, {
    headers: { host }
  })

describe('GET /.well-known/oauth-authorization-server', () => {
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

  it('answers the atproto metadata on a PDS hostname with OAuth on', async () => {
    const response = await GET(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    const data = await response.json()
    expect(data).toMatchObject({
      issuer: 'https://pds.social.example',
      authorization_endpoint:
        'https://pds.social.example/api/atproto-oauth/authorize',
      pushed_authorization_request_endpoint:
        'https://pds.social.example/api/atproto-oauth/par',
      require_pushed_authorization_requests: true,
      client_id_metadata_document_supported: true,
      scopes_supported: [
        'atproto',
        'transition:generic',
        'transition:chat.bsky',
        'transition:email'
      ]
    })
  })

  it('keeps the Mastodon metadata on a served domain', async () => {
    const response = await GET(request('social.example'), {
      params: Promise.resolve({})
    })
    const data = await response.json()
    expect(data.authorization_endpoint).toContain('/api/auth/oauth2/authorize')
    expect(data.app_registration_endpoint).toContain('/api/v1/apps')
    expect(data.pushed_authorization_request_endpoint).toBeUndefined()
  })

  it('keeps the Mastodon metadata on a PDS hostname with OAuth off', async () => {
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(false)
    const response = await GET(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    const data = await response.json()
    expect(data.authorization_endpoint).toContain('/api/auth/oauth2/authorize')
    expect(data.pushed_authorization_request_endpoint).toBeUndefined()
  })
})
