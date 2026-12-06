import { NextRequest } from 'next/server'

import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { isPdsOAuthEnabled } from '@/lib/services/pds/oauth/gate'

import { OPTIONS, POST } from './route'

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
  new NextRequest(`https://${host}/api/atproto-oauth/par`, {
    method: 'POST',
    headers: { host, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'client_id=http%3A%2F%2Flocalhost'
  })

describe('POST /api/atproto-oauth/par', () => {
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = PDS_ENV
    resetServedDomainsForTests()
    setServedDomainsForTests([])
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(true)
  })

  afterAll(() => {
    resetServedDomainsForTests()
    if (originalPds === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = originalPds
  })

  it('answers 404 on a non-PDS hostname', async () => {
    const response = await POST(request('social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(404)
  })

  it('answers 501 when OAuth is off', async () => {
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(false)
    const response = await POST(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(501)
  })

  it('answers the CORS preflight', async () => {
    const response = await OPTIONS()
    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
      'DPoP'
    )
  })
})
