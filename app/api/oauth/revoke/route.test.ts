import { NextRequest } from 'next/server'

import { logger } from '@/lib/utils/logger'

import { POST } from './route'

const mockAuthHandler = vi.fn()
const mockGetAuthMethod = vi.fn()

vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test'
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => ({
    getOAuthClientTokenEndpointAuthMethod: mockGetAuthMethod
  })
}))

vi.mock('@/lib/services/auth/auth', () => ({
  getAuth: () => ({ handler: mockAuthHandler })
}))

const createRequest = (
  body = 'token=abc&token_type_hint=access_token',
  headers: Record<string, string> = {}
) =>
  new NextRequest('https://llun.test/api/oauth/revoke', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: 'Basic Y2xpZW50OnNlY3JldA==',
      ...headers
    },
    body
  })

describe('POST /api/oauth/revoke', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthHandler.mockResolvedValue(new Response('{}', { status: 200 }))
    mockGetAuthMethod.mockResolvedValue('client_secret_basic')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('forwards the revocation request unchanged to better-auth and answers 200 with an empty object', async () => {
    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})

    expect(mockAuthHandler).toHaveBeenCalledTimes(1)
    const proxied = mockAuthHandler.mock.calls[0][0] as Request
    expect(proxied.url).toBe('https://llun.test/api/auth/oauth2/revoke')
    expect(proxied.method).toBe('POST')
    expect(proxied.headers.get('authorization')).toBe(
      'Basic Y2xpZW50OnNlY3JldA=='
    )
    expect(proxied.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded'
    )
    await expect(proxied.text()).resolves.toBe(
      'token=abc&token_type_hint=access_token'
    )
  })

  it('sends a Basic header as body credentials for an app registered with client_secret_post', async () => {
    mockGetAuthMethod.mockResolvedValue('client_secret_post')

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(mockGetAuthMethod).toHaveBeenCalledWith({ clientId: 'client' })
    const proxied = mockAuthHandler.mock.calls[0][0] as Request
    expect(proxied.headers.get('authorization')).toBeNull()
    await expect(proxied.text()).resolves.toBe(
      'token=abc&token_type_hint=access_token&client_id=client&client_secret=secret'
    )
  })

  it('leaves the body of a public client, with a refresh token, as it is', async () => {
    const body = 'token=abc&token_type_hint=refresh_token&client_id=public'

    const response = await POST(createRequest(body, { authorization: '' }), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(mockGetAuthMethod).not.toHaveBeenCalled()
    const proxied = mockAuthHandler.mock.calls[0][0] as Request
    await expect(proxied.text()).resolves.toBe(body)
  })

  it('answers 500 without forwarding when the app cannot be looked up', async () => {
    mockGetAuthMethod.mockRejectedValue(new Error('database down'))

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  it.each([
    [
      'JSON',
      'application/json',
      '{"token":"abc","client_id":"client","client_secret":"secret"}'
    ],
    [
      'multipart',
      'multipart/form-data; boundary=x',
      [
        ['token', 'abc'],
        ['client_id', 'client'],
        ['client_secret', 'secret']
      ]
        .map(
          ([name, value]) =>
            `--x\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
        )
        .join('') + '--x--\r\n'
    ]
  ])(
    'accepts a %s body and drops the session cookie',
    async (_name, contentType, body) => {
      const response = await POST(
        createRequest(body, {
          'content-type': contentType,
          authorization: '',
          cookie: 'better-auth.session_token=abc'
        }),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      const proxied = mockAuthHandler.mock.calls[0][0] as Request
      expect(proxied.headers.get('cookie')).toBeNull()
      expect(proxied.headers.get('content-type')).toBe(
        'application/x-www-form-urlencoded'
      )
      await expect(proxied.text()).resolves.toBe(
        'token=abc&client_id=client&client_secret=secret'
      )
    }
  )

  it.each([
    [401, 'Basic !', 'token=abc'],
    [400, 'Basic Y2xpZW50OnNlY3JldA==', 'token=abc&client_id=other'],
    [400, 'Basic Y2xpZW50OnNlY3JldA==', 'token=abc&client_secret=secret'],
    [413, '', `token=${'a'.repeat(64 * 1024)}`]
  ])(
    'answers %i itself when the credentials or body do not add up (%s)',
    async (status, authorization, body) => {
      const response = await POST(createRequest(body, { authorization }), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(status)
      expect(mockAuthHandler).not.toHaveBeenCalled()
    }
  )

  it('answers 401 naming the Basic scheme when better-auth refuses the credentials', async () => {
    mockAuthHandler.mockResolvedValue(
      new Response('{"error":"invalid_client"}', { status: 400 })
    )

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Basic realm="oauth"')
  })

  it.each([
    [400, { error: 'invalid_request' }],
    [401, { error: 'invalid_client' }],
    [404, { error: 'not_found' }]
  ])(
    'propagates better-auth %i with its error body (RFC 7009 §2.2)',
    async (status, errorBody) => {
      mockAuthHandler.mockResolvedValue(
        new Response(JSON.stringify(errorBody), { status })
      )
      const errorSpy = vi.spyOn(logger, 'error')

      const response = await POST(createRequest(), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(status)
      await expect(response.json()).resolves.toEqual(errorBody)
      expect(errorSpy).not.toHaveBeenCalled()
    }
  )

  it('maps a 4xx status outside the supported set to 400', async () => {
    mockAuthHandler.mockResolvedValue(
      new Response(JSON.stringify({ error: 'teapot' }), { status: 418 })
    )

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'teapot' })
  })

  it('logs and propagates a better-auth 5xx', async () => {
    mockAuthHandler.mockResolvedValue(
      new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 })
    )
    const errorSpy = vi.spyOn(logger, 'error')

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(503)
    expect(errorSpy).toHaveBeenCalledWith({
      message: 'Token revocation failed',
      status: 503
    })
  })

  it('maps a 5xx status outside the supported set to 500', async () => {
    mockAuthHandler.mockResolvedValue(new Response('{}', { status: 504 }))

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
  })

  it('falls back to an empty error body when better-auth returns a non-JSON failure', async () => {
    mockAuthHandler.mockResolvedValue(
      new Response('<html>bad gateway</html>', { status: 401 })
    )

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({})
  })

  it('answers 500 and logs when the better-auth handler throws', async () => {
    const failure = new Error('database down')
    mockAuthHandler.mockRejectedValue(failure)
    const errorSpy = vi.spyOn(logger, 'error')

    const response = await POST(createRequest(), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
    expect(errorSpy).toHaveBeenCalledWith({
      message: 'Token revocation threw',
      error: failure
    })
  })
})
