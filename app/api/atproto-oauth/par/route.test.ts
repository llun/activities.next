import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { isPdsOAuthEnabled } from '@/lib/services/pds/oauth/gate'
import { handlePdsOAuthPar } from '@/lib/services/pds/oauth/par'

import { OPTIONS, POST } from './route'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({
    consumeRateLimit: vi.fn(async () => ({
      allowed: true,
      retryAfterSeconds: 0,
      limit: 1,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 60
    }))
  }))
}))
vi.mock('@/lib/services/pds/oauth/gate', () => ({
  isPdsOAuthEnabled: vi.fn(async () => true),
  getPdsOAuthIssuer: vi.fn(() => 'https://pds.social.example')
}))
vi.mock('@/lib/services/pds/oauth/par', () => ({
  handlePdsOAuthPar: vi.fn()
}))

const PDS_ENV = JSON.stringify({
  'social.example': {
    enabled: true,
    hostname: 'pds.social.example',
    oauth: true
  }
})

const request = (
  host: string,
  {
    contentType = 'application/x-www-form-urlencoded',
    body = 'client_id=http%3A%2F%2Flocalhost'
  }: { contentType?: string; body?: string } = {}
) =>
  new NextRequest(`https://${host}/api/atproto-oauth/par`, {
    method: 'POST',
    headers: { host, 'content-type': contentType },
    body
  })

describe('POST /api/atproto-oauth/par', () => {
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS
  const originalKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = PDS_ENV
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
    resetServedDomainsForTests()
    setServedDomainsForTests([])
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(true)
    vi.mocked(handlePdsOAuthPar).mockReset()
  })

  afterAll(() => {
    resetServedDomainsForTests()
    if (originalPds === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = originalPds
    if (originalKeys === undefined) {
      delete process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
    } else {
      process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = originalKeys
    }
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

  it('refuses a body that is not a form', async () => {
    const response = await POST(
      request('pds.social.example', { contentType: 'application/json' }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'invalid_request'
    })
    expect(handlePdsOAuthPar).not.toHaveBeenCalled()
  })

  it('refuses a body over the size cap', async () => {
    const response = await POST(
      request('pds.social.example', { body: 'a'.repeat(64 * 1024 + 1) }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(413)
    expect(handlePdsOAuthPar).not.toHaveBeenCalled()
  })

  it('answers an unexpected failure as a JSON server_error with the nonce', async () => {
    vi.mocked(handlePdsOAuthPar).mockRejectedValue(new Error('boom'))
    const response = await POST(request('pds.social.example'), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(500)
    expect(response.headers.get('DPoP-Nonce')).toBeTruthy()
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    await expect(response.json()).resolves.toMatchObject({
      error: 'server_error'
    })
  })
})
