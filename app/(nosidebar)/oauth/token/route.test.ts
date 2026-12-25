import { NextRequest } from 'next/server'

import { POST } from './route'

const mockAuthHandler = vi.fn()
const mockLoggerWarn = vi.fn()
const mockLoggerError = vi.fn()
const mockClients = new Map<string, Record<string, unknown>>()
let mockClientLookupCount = 0
let mockAuthMethodLookupCount = 0
let mockClientLookupError: Error | null = null
let mockAuthMethodLookupError: Error | null = null

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: 'llun.test'
  }),
  getBaseURL: () => 'https://llun.test'
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => ({
    isOAuthClientPKCERequired: ({ clientId }: { clientId: string }) => {
      mockClientLookupCount += 1
      if (mockClientLookupError) return Promise.reject(mockClientLookupError)
      return Promise.resolve(Boolean(mockClients.get(clientId)?.requirePKCE))
    },
    getOAuthClientTokenEndpointAuthMethod: ({
      clientId
    }: {
      clientId: string
    }) => {
      mockAuthMethodLookupCount += 1
      if (mockAuthMethodLookupError) {
        return Promise.reject(mockAuthMethodLookupError)
      }
      const client = mockClients.get(clientId)
      if (!client) return Promise.resolve(undefined)
      return Promise.resolve(
        (client.tokenEndpointAuthMethod as string | null | undefined) ?? null
      )
    }
  })
}))

vi.mock('@/lib/services/auth/auth', () => ({
  getAuth: () => ({
    handler: mockAuthHandler
  })
}))

vi.mock('@/lib/utils/logger', () => {
  const logger = {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    info: vi.fn(),
    debug: vi.fn(),
    child: () => logger
  }
  return { logger }
})

const encodeFormBasic = (
  clientId: string,
  clientSecret: string,
  scheme = 'Basic'
) => {
  const encode = (v: string) => new URLSearchParams({ v }).toString().slice(2)
  const payload = `${encode(clientId)}:${encode(clientSecret)}`
  return `${scheme} ${Buffer.from(payload, 'utf8').toString('base64')}`
}

describe('OAuth token endpoint', () => {
  beforeEach(() => {
    mockAuthHandler.mockReset()
    mockLoggerWarn.mockReset()
    mockLoggerError.mockReset()
    mockClients.clear()
    mockClientLookupCount = 0
    mockAuthMethodLookupCount = 0
    mockClientLookupError = null
    mockAuthMethodLookupError = null
  })

  test('rejects authorization-code exchanges for PKCE-required clients when code_verifier is missing', async () => {
    mockClients.set('pkce-client', {
      clientId: 'pkce-client',
      requirePKCE: true
    })
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'pkce-client',
        client_secret: 'client-secret',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'PKCE is required for this client'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  // RFC 6749 §5.1: a token response must not be cached. The body is rebuilt
  // through apiResponse, which does not carry better-auth's own headers over.
  test('marks an issued token response no-store', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json(
        { access_token: 'issued', token_type: 'Bearer' },
        { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
      )
    )

    const response = await POST(
      new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: 'client-id',
          client_secret: 'client-secret'
        })
      })
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      access_token: 'issued'
    })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Pragma')).toBe('no-cache')
  })

  test('accepts a case-insensitive Basic auth scheme during PKCE preflight', async () => {
    mockClients.set('pkce-client', {
      clientId: 'pkce-client',
      requirePKCE: true
    })
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `basic ${Buffer.from('pkce-client:client-secret').toString('base64')}`
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'PKCE is required for this client'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('proxies authorization-code exchanges with unpadded Basic credentials and no body client_id when PKCE is not required', async () => {
    mockClients.set('non-pkce-client', {
      clientId: 'non-pkce-client',
      requirePKCE: false
    })
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'authorization-code',
      redirect_uri: 'https://client.llun.dev/callback'
    })
    const credentials = Buffer.from('non-pkce-client:client-secret').toString(
      'base64'
    )
    const unpaddedCredentials = credentials.replace(/=+$/, '')
    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.get('authorization')).toBe(
        `Basic ${unpaddedCredentials}`
      )
      await expect(request.text()).resolves.toBe(body.toString())
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${unpaddedCredentials}`
      },
      body
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('rejects a mismatched body client_id alongside Basic auth with 400 invalid_request', async () => {
    mockClients.set('pkce-client', {
      clientId: 'pkce-client',
      requirePKCE: true
    })
    mockClients.set('non-pkce-client', {
      clientId: 'non-pkce-client',
      requirePKCE: false
    })
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Origin: 'https://client.llun.dev',
        authorization: `Basic ${Buffer.from('pkce-client:client-secret').toString('base64')}`
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'non-pkce-client',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'invalid_request'
    })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://client.llun.dev'
    )
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test.each([
    [
      'missing colon delimiter',
      `Basic ${Buffer.from('malformed-client-id').toString('base64')}`
    ],
    [
      'non-base64 character',
      `Basic ${Buffer.from('shadow-client:client-secret').toString('base64')}!`
    ],
    [
      'partial base64 padding',
      `Basic ${Buffer.from('pkce-client:client-secret').toString('base64').replace(/=+$/, '')}=`
    ],
    ['base64 length mod 4 === 1', 'Basic Zm9vO'],
    ['empty Basic credentials', 'Basic '],
    ['bare Basic scheme', 'Basic'],
    [
      'a tab after the scheme',
      `Basic\t${Buffer.from('pkce-client:client-secret').toString('base64')}`
    ],
    [
      'empty client_id',
      `Basic ${Buffer.from(':client-secret').toString('base64')}`
    ],
    [
      'empty client_secret',
      `Basic ${Buffer.from('pkce-client:').toString('base64')}`
    ],
    [
      'raw ampersand after client_id',
      `Basic ${Buffer.from('pkce-client&v=z:client-secret').toString('base64')}`
    ],
    [
      'bad percent escape in client_id',
      `Basic ${Buffer.from('pkce%ZZ:client-secret').toString('base64')}`
    ],
    [
      'truncated percent escape in client_secret',
      `Basic ${Buffer.from('pkce-client:sec%2').toString('base64')}`
    ],
    [
      'invalid UTF-8 percent escape',
      `Basic ${Buffer.from('pkce-client:%FF').toString('base64')}`
    ],
    [
      'invalid UTF-8 bytes in base64 payload',
      `Basic ${Buffer.from([0x61, 0x3a, 0xff]).toString('base64')}`
    ],
    [
      'lowercase basic scheme with malformed credentials',
      `basic ${Buffer.from('no-colon').toString('base64')}`
    ]
  ])(
    'rejects malformed Basic header (%s) with 401 invalid_client and WWW-Authenticate',
    async (_label, authorization) => {
      mockAuthHandler.mockResolvedValue(
        Response.json({ access_token: 'should-not-issue' })
      )

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          Origin: 'https://client.llun.dev',
          authorization
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials'
        })
      })

      const response = await POST(req)

      expect(response.status).toBe(401)
      await expect(response.json()).resolves.toMatchObject({
        error: 'invalid_client'
      })
      expect(response.headers.get('WWW-Authenticate')).toMatch(
        /^Basic realm=".+"$/
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://client.llun.dev'
      )
      expect(mockAuthHandler).not.toHaveBeenCalled()
      expect(JSON.stringify(mockLoggerWarn.mock.calls)).not.toContain(
        'client-secret'
      )
    }
  )

  test('rejects authorization-code exchanges without client credentials before proxying', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_client'
    })
    expect(response.status).toBe(401)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('normalizes token request content type before PKCE validation', async () => {
    mockClients.set('pkce-client', {
      clientId: 'pkce-client',
      requirePKCE: true
    })
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'Application/X-WWW-Form-Urlencoded; Charset=UTF-8'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'pkce-client',
        client_secret: 'client-secret',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'PKCE is required for this client'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('rejects token requests with an unsupported content type before proxying', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'grant_type=authorization_code&client_id=pkce-client'
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description:
        'Token requests must use application/x-www-form-urlencoded, multipart/form-data, or application/json'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('normalizes multipart/form-data token requests to urlencoded before proxying', async () => {
    // Reproduces Ivory: it posts the token request as multipart/form-data, which
    // the proxy previously rejected with a 400 before better-auth ever saw it.
    const boundary = '_X__X__X___X_XXXX_____X_X__X_X_XX_'
    const fields = {
      grant_type: 'authorization_code',
      client_id: 'non-pkce-client',
      client_secret: 'client-secret',
      code: 'authorization-code',
      code_verifier: 'verifier',
      redirect_uri: 'https://client.llun.dev/callback'
    }
    const multipartBody = `${Object.entries(fields)
      .map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
      .join('')}--${boundary}--\r\n`

    const expectedBody = new URLSearchParams(fields).toString()

    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.get('content-type')).toBe(
        'application/x-www-form-urlencoded'
      )
      await expect(request.text()).resolves.toBe(expectedBody)
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      body: multipartBody
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('normalizes application/json token requests to urlencoded before proxying', async () => {
    const expectedBody = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'non-pkce-client',
      client_secret: 'client-secret',
      code: 'authorization-code',
      code_verifier: 'verifier',
      redirect_uri: 'https://client.llun.dev/callback'
    }).toString()

    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.get('content-type')).toBe(
        'application/x-www-form-urlencoded'
      )
      await expect(request.text()).resolves.toBe(expectedBody)
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: 'non-pkce-client',
        client_secret: 'client-secret',
        code: 'authorization-code',
        code_verifier: 'verifier',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('checks PKCE against the last value of a repeated parameter', async () => {
    mockClients.set('pkce-client', {
      clientId: 'pkce-client',
      requirePKCE: true
    })

    const response = await POST(
      new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=refresh_token&grant_type=authorization_code&code=abc&client_id=pkce-client'
      })
    )

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'PKCE is required for this client'
    })
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('rejects malformed JSON token bodies with a 400', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not valid json'
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'Unable to read request body'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test.each([
    ['null', 'null'],
    ['an array', '[]'],
    ['a string', '"grant_type=client_credentials"']
  ])(
    'rejects a JSON token body that parses to %s with a 400',
    async (_label, body) => {
      mockAuthHandler.mockResolvedValue(
        Response.json({ access_token: 'should-not-issue' })
      )

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body
      })

      const response = await POST(req)

      await expect(response.json()).resolves.toEqual({
        error: 'invalid_request',
        error_description: 'Unable to read request body'
      })
      expect(response.status).toBe(400)
      expect(mockAuthHandler).not.toHaveBeenCalled()
    }
  )

  test('rejects a multipart body that is missing its declared boundary with a 400', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=EXPECTED_BOUNDARY'
      },
      // Body never contains `--EXPECTED_BOUNDARY`; a garbled multipart body must
      // map to the 400 unreadable path, not forward as an empty urlencoded body.
      body: 'grant_type=client_credentials&client_id=c'
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'Unable to read request body'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('parses a multipart body that uses LF line endings', async () => {
    const boundary = 'LF_BOUNDARY'
    const fields = {
      grant_type: 'client_credentials',
      client_id: 'lf-client',
      client_secret: 'lf-secret'
    }
    // LF-only line endings (some clients/proxies normalize CRLF to LF).
    const multipartBody = `${Object.entries(fields)
      .map(
        ([name, value]) =>
          `--${boundary}\nContent-Disposition: form-data; name="${name}"\n\n${value}\n`
      )
      .join('')}--${boundary}--\n`

    const expectedBody = new URLSearchParams(fields).toString()

    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.get('content-type')).toBe(
        'application/x-www-form-urlencoded'
      )
      await expect(request.text()).resolves.toBe(expectedBody)
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      body: multipartBody
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('normalizes a multipart body with a quoted boundary', async () => {
    const boundary = 'QUOTED_BOUNDARY'
    const fields = {
      grant_type: 'client_credentials',
      client_id: 'quoted-client',
      client_secret: 'quoted-secret'
    }
    const multipartBody = `${Object.entries(fields)
      .map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
      .join('')}--${boundary}--\r\n`

    mockAuthHandler.mockImplementation(async (request: Request) => {
      await expect(request.text()).resolves.toBe(
        new URLSearchParams(fields).toString()
      )
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      // RFC 2046 permits a quoted boundary; some middleware re-quotes it.
      headers: {
        'content-type': `multipart/form-data; boundary="${boundary}"`
      },
      body: multipartBody
    })

    const response = await POST(req)

    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('skips file parts (Content-Disposition with filename) in multipart bodies', async () => {
    const boundary = 'FILE_BOUNDARY'
    const multipartBody =
      `--${boundary}\r\nContent-Disposition: form-data; name="grant_type"\r\n\r\nclient_credentials\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="upload"; filename="secret.txt"\r\n\r\nSHOULD_BE_IGNORED\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="client_id"\r\n\r\nfile-client\r\n` +
      `--${boundary}--\r\n`

    mockAuthHandler.mockImplementation(async (request: Request) => {
      const text = await request.text()
      const params = new URLSearchParams(text)
      expect(params.get('grant_type')).toBe('client_credentials')
      expect(params.get('client_id')).toBe('file-client')
      // The file part must not leak into the forwarded params.
      expect(params.has('upload')).toBe(false)
      expect(text).not.toContain('SHOULD_BE_IGNORED')
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      body: multipartBody
    })

    const response = await POST(req)

    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('does not look up the client during PKCE preflight when code_verifier is present', async () => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'pkce-client',
      client_secret: 'client-secret',
      code: 'authorization-code',
      code_verifier: 'valid-code-verifier',
      redirect_uri: 'https://client.llun.dev/callback'
    })
    mockAuthHandler.mockImplementation(async (request: Request) => {
      await expect(request.text()).resolves.toBe(body.toString())
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockClientLookupCount).toBe(0)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('filters destination-conflicting headers before proxying to the auth handler', async () => {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'client-id',
      client_secret: 'client-secret'
    })
    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.get('authorization')).toBe('Bearer original')
      expect(request.headers.get('content-type')).toBe(
        'application/x-www-form-urlencoded'
      )
      expect(request.headers.has('host')).toBe(false)
      expect(request.headers.has('content-length')).toBe(false)
      expect(request.headers.has('cookie')).toBe(false)
      await expect(request.text()).resolves.toBe(body.toString())
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        authorization: 'Bearer original',
        'content-type': 'application/x-www-form-urlencoded',
        host: 'llun.test',
        'content-length': '999',
        cookie: 'better-auth.session_token=should-not-forward'
      },
      body
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('strips forwarded cookies so native OAuth clients are not rejected by the CSRF origin check', async () => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'non-pkce-client',
      code: 'authorization-code',
      code_verifier: 'verifier',
      redirect_uri: 'https://client.llun.dev/callback'
    })
    mockAuthHandler.mockImplementation(async (request: Request) => {
      expect(request.headers.has('cookie')).toBe(false)
      await expect(request.text()).resolves.toBe(body.toString())
      return Response.json({ access_token: 'issued' })
    })

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: 'better-auth.session_token=from-in-app-browser'
      },
      body
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      access_token: 'issued',
      created_at: expect.any(Number)
    })
    expect(response.status).toBe(200)
    expect(mockAuthHandler).toHaveBeenCalled()
  })

  test('returns OAuth server_error when PKCE preflight fails internally', async () => {
    mockClientLookupError = new Error('database unavailable')

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'pkce-client',
        client_secret: 'client-secret',
        code: 'authorization-code',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'server_error'
    })
    expect(response.status).toBe(500)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('rejects oversized token bodies before buffering them for PKCE checks', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': '65537'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'pkce-client',
        code: 'authorization-code'
      })
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'Request body is too large'
    })
    expect(response.status).toBe(413)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('rejects token bodies that cannot be read with a bounded stream', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Origin: 'https://client.llun.dev'
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: 'client-id',
        client_secret: 'client-secret'
      })
    })
    const arrayBufferSpy = vi.spyOn(req, 'arrayBuffer')
    Object.defineProperty(req, 'body', {
      value: {},
      configurable: true
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'Unable to read request body'
    })
    expect(response.status).toBe(400)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://client.llun.dev'
    )
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('rejects token body streams that yield invalid numeric chunks', async () => {
    mockAuthHandler.mockResolvedValue(
      Response.json({ access_token: 'should-not-issue' })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: 'client-id',
        client_secret: 'client-secret'
      })
    })
    Object.defineProperty(req, 'body', {
      value: {
        async *[Symbol.asyncIterator]() {
          yield 256
        }
      },
      configurable: true
    })

    const response = await POST(req)

    await expect(response.json()).resolves.toEqual({
      error: 'invalid_request',
      error_description: 'Unable to read request body'
    })
    expect(response.status).toBe(400)
    expect(mockAuthHandler).not.toHaveBeenCalled()
  })

  test('logs a redacted request and upstream body when better-auth rejects the exchange', async () => {
    mockClients.set('non-pkce-client', {
      clientId: 'non-pkce-client',
      requirePKCE: false
    })
    mockAuthHandler.mockResolvedValue(
      Response.json({ error: 'invalid_grant' }, { status: 400 })
    )

    const req = new NextRequest('https://llun.test/oauth/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: 'session=secret; theme=dark'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'non-pkce-client',
        code: 'authorization-code',
        code_verifier: 'pkce-secret',
        redirect_uri: 'https://client.llun.dev/callback'
      })
    })

    const response = await POST(req)
    expect(response.status).toBe(400)

    const upstreamLog = mockLoggerWarn.mock.calls.find(
      ([payload]) => (payload as { reason?: string }).reason === 'upstream'
    )
    expect(upstreamLog).toBeDefined()
    const [payload] = upstreamLog as [Record<string, unknown>, string]
    // Request secrets and the session cookie are redacted; the non-secret
    // upstream OAuth error passes through.
    expect(payload.requestBody).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'non-pkce-client',
      code: '[REDACTED]',
      code_verifier: '[REDACTED]'
    })
    expect(payload.headers).toMatchObject({ cookie: '[REDACTED]' })
    expect(payload.upstreamBody).toEqual({ error: 'invalid_grant' })
  })

  describe('HTTP Basic client authentication (RFC 6749 §2.3 / §2.3.1)', () => {
    test.each([
      [
        'different client_secret',
        'grant_type=client_credentials&client_secret=other'
      ],
      [
        'identical client_secret',
        'grant_type=client_credentials&client_secret=super-secret'
      ],
      [
        'repeated client_secret',
        'grant_type=client_credentials&client_secret=a&client_secret=b'
      ],
      [
        'client_assertion',
        'grant_type=client_credentials&client_assertion=jwt'
      ],
      [
        'client_assertion_type',
        'grant_type=client_credentials&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
      ],
      [
        'repeated matching client_id',
        'grant_type=client_credentials&client_id=post-client&client_id=post-client'
      ]
    ])(
      'rejects Basic combined with %s in body with 400 invalid_request',
      async (_label, body) => {
        mockClients.set('post-client', {
          clientId: 'post-client',
          tokenEndpointAuthMethod: 'client_secret_post',
          requirePKCE: false
        })

        const req = new NextRequest('https://llun.test/oauth/token', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            Origin: 'https://client.llun.dev',
            authorization: encodeFormBasic('post-client', 'super-secret')
          },
          body
        })

        const response = await POST(req)

        expect(response.status).toBe(400)
        await expect(response.json()).resolves.toMatchObject({
          error: 'invalid_request'
        })
        expect(response.headers.get('Cache-Control')).toBe('no-store')
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
          'https://client.llun.dev'
        )
        expect(mockAuthHandler).not.toHaveBeenCalled()
        // Secret must never appear in any warn log.
        expect(JSON.stringify(mockLoggerWarn.mock.calls)).not.toContain(
          'super-secret'
        )
      }
    )

    test('translates Basic to urlencoded body and drops Authorization for a client registered as client_secret_post', async () => {
      mockClients.set('id:with%special+chars space', {
        clientId: 'id:with%special+chars space',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      const secret = 'sec:ret%20+café space'

      mockAuthHandler.mockImplementation(async (request: Request) => {
        expect(request.headers.has('authorization')).toBe(false)
        expect(request.headers.get('content-type')).toBe(
          'application/x-www-form-urlencoded'
        )
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.get('grant_type')).toBe('client_credentials')
        expect(forwarded.get('scope')).toBe('read')
        expect(forwarded.getAll('client_id')).toEqual([
          'id:with%special+chars space'
        ])
        expect(forwarded.getAll('client_secret')).toEqual([secret])
        return Response.json({ access_token: 'issued' })
      })

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: encodeFormBasic(
            'id:with%special+chars space',
            secret,
            'basic'
          )
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          scope: 'read'
        })
      })

      const response = await POST(req)

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        access_token: 'issued'
      })
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(mockAuthHandler).toHaveBeenCalledTimes(1)
    })

    test('allows a matching body client_id alongside Basic and does not duplicate it when forwarding as client_secret_post', async () => {
      mockClients.set('post-client', {
        clientId: 'post-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      mockAuthHandler.mockImplementation(async (request: Request) => {
        expect(request.headers.has('authorization')).toBe(false)
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.getAll('client_id')).toEqual(['post-client'])
        expect(forwarded.getAll('client_secret')).toEqual(['secret-val'])
        return Response.json({ access_token: 'issued' })
      })

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: encodeFormBasic('post-client', 'secret-val')
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: 'post-client'
        })
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
      expect(mockAuthHandler).toHaveBeenCalledTimes(1)
    })

    test('counts body parameters sent without a value as omitted beside Basic', async () => {
      mockClients.set('post-client', {
        clientId: 'post-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      mockAuthHandler.mockImplementation(async (request: Request) => {
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.getAll('client_id')).toEqual(['post-client'])
        expect(forwarded.getAll('client_secret')).toEqual(['super-secret'])
        return Response.json({ access_token: 'issued' })
      })

      const response = await POST(
        new NextRequest('https://llun.test/oauth/token', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: encodeFormBasic('post-client', 'super-secret')
          },
          body: 'grant_type=client_credentials&client_id=&client_secret='
        })
      )
      expect(response.status).toBe(200)
    })

    test('splits Basic credentials at the first colon so an unencoded colon in the secret survives', async () => {
      mockClients.set('colon-client', {
        clientId: 'colon-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      mockAuthHandler.mockImplementation(async (request: Request) => {
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.get('client_id')).toBe('colon-client')
        expect(forwarded.get('client_secret')).toBe('part1:part2')
        return Response.json({ access_token: 'issued' })
      })

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Basic ${Buffer.from('colon-client:part1:part2').toString('base64')}`
        },
        body: new URLSearchParams({ grant_type: 'client_credentials' })
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
    })

    test('reads Basic credentials written in the URL-safe base64 alphabet', async () => {
      mockClients.set('post-client', {
        clientId: 'post-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      const credentials =
        Buffer.from('post-client:???>>>').toString('base64url')
      expect(credentials).toMatch(/[-_]/)
      mockAuthHandler.mockImplementation(async (request: Request) => {
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.get('client_secret')).toBe('???>>>')
        return Response.json({ access_token: 'issued' })
      })

      const response = await POST(
        new NextRequest('https://llun.test/oauth/token', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: `Basic ${credentials}`
          },
          body: new URLSearchParams({ grant_type: 'client_credentials' })
        })
      )
      expect(response.status).toBe(200)
    })

    test.each([
      ['client_secret_basic', 'client_secret_basic'],
      ['null (default basic)', null],
      ['none (public client)', 'none'],
      ['unknown client', undefined]
    ])(
      'forwards Basic unchanged without injecting body credentials for %s',
      async (_label, registeredMethod) => {
        if (registeredMethod !== undefined) {
          mockClients.set('basic-client', {
            clientId: 'basic-client',
            tokenEndpointAuthMethod: registeredMethod,
            requirePKCE: false
          })
        }
        const authHeader = encodeFormBasic('basic-client', 'the-secret')
        mockAuthHandler.mockImplementation(async (request: Request) => {
          expect(request.headers.get('authorization')).toBe(authHeader)
          const forwarded = new URLSearchParams(await request.text())
          expect(forwarded.has('client_secret')).toBe(false)
          expect(forwarded.has('client_id')).toBe(false)
          return registeredMethod === 'none' || registeredMethod === undefined
            ? Response.json({ error: 'invalid_client' }, { status: 401 })
            : Response.json({ access_token: 'issued' })
        })

        const req = new NextRequest('https://llun.test/oauth/token', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: authHeader
          },
          body: new URLSearchParams({ grant_type: 'client_credentials' })
        })

        const response = await POST(req)
        if (registeredMethod === 'none' || registeredMethod === undefined) {
          expect(response.status).toBe(401)
          expect(response.headers.get('WWW-Authenticate')).toMatch(
            /^Basic realm=".+"$/
          )
        } else {
          expect(response.status).toBe(200)
        }
        expect(mockAuthHandler).toHaveBeenCalledTimes(1)
      }
    )

    test('uses the RFC 6749 §2.3.1 form-decoded client_id for PKCE preflight', async () => {
      mockClients.set('pkce:client 1', {
        clientId: 'pkce:client 1',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: true
      })

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: encodeFormBasic('pkce:client 1', 'client-secret')
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'authorization-code',
          redirect_uri: 'https://client.llun.dev/callback'
        })
      })

      const response = await POST(req)

      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({
        error: 'invalid_request',
        error_description: 'PKCE is required for this client'
      })
      expect(mockAuthHandler).not.toHaveBeenCalled()
    })

    test('returns 401 with WWW-Authenticate and never logs the secret when better-auth rejects a translated Basic request as invalid_client', async () => {
      mockClients.set('post-client', {
        clientId: 'post-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      mockAuthHandler.mockResolvedValue(
        Response.json(
          {
            error: 'invalid_client',
            error_description: 'invalid client_secret'
          },
          { status: 400 }
        )
      )

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          Origin: 'https://client.llun.dev',
          authorization: encodeFormBasic('post-client', 'wrong-secret-value')
        },
        body: new URLSearchParams({ grant_type: 'client_credentials' })
      })

      const response = await POST(req)

      expect(response.status).toBe(401)
      await expect(response.json()).resolves.toEqual({
        error: 'invalid_client',
        error_description: 'invalid client_secret'
      })
      expect(response.headers.get('WWW-Authenticate')).toMatch(
        /^Basic realm=".+"$/
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://client.llun.dev'
      )
      expect(JSON.stringify(mockLoggerWarn.mock.calls)).not.toContain(
        'wrong-secret-value'
      )
    })

    test('returns 500 server_error with no-store and CORS when auth-method lookup throws', async () => {
      mockAuthMethodLookupError = new Error('database unavailable')

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          Origin: 'https://client.llun.dev',
          authorization: encodeFormBasic('post-client', 'secret-never-logged')
        },
        body: new URLSearchParams({ grant_type: 'client_credentials' })
      })

      const response = await POST(req)

      expect(response.status).toBe(500)
      await expect(response.json()).resolves.toEqual({ error: 'server_error' })
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://client.llun.dev'
      )
      expect(mockAuthHandler).not.toHaveBeenCalled()
      expect(JSON.stringify(mockLoggerError.mock.calls)).not.toContain(
        'secret-never-logged'
      )
    })

    test('does not query auth method when no Basic header is sent', async () => {
      mockAuthHandler.mockResolvedValue(
        Response.json({ access_token: 'issued' })
      )

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: 'client-id',
          client_secret: 'client-secret'
        })
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
      expect(mockAuthMethodLookupCount).toBe(0)
    })

    test('translates Basic with a JSON body for a client_secret_post client', async () => {
      mockClients.set('json-post-client', {
        clientId: 'json-post-client',
        tokenEndpointAuthMethod: 'client_secret_post',
        requirePKCE: false
      })
      mockAuthHandler.mockImplementation(async (request: Request) => {
        expect(request.headers.has('authorization')).toBe(false)
        expect(request.headers.get('content-type')).toBe(
          'application/x-www-form-urlencoded'
        )
        const forwarded = new URLSearchParams(await request.text())
        expect(forwarded.get('grant_type')).toBe('client_credentials')
        expect(forwarded.get('client_id')).toBe('json-post-client')
        expect(forwarded.get('client_secret')).toBe('json-secret')
        return Response.json({ access_token: 'issued' })
      })

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: encodeFormBasic('json-post-client', 'json-secret')
        },
        body: JSON.stringify({ grant_type: 'client_credentials' })
      })

      const response = await POST(req)
      expect(response.status).toBe(200)
      expect(mockAuthHandler).toHaveBeenCalledTimes(1)
    })

    test('rejects repeated client_id in a multipart body alongside Basic with 400 invalid_request', async () => {
      const boundary = 'REPEAT_BOUNDARY'
      const multipartBody =
        `--${boundary}\r\nContent-Disposition: form-data; name="grant_type"\r\n\r\nclient_credentials\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="client_id"\r\n\r\npost-client\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="client_id"\r\n\r\npost-client\r\n` +
        `--${boundary}--\r\n`

      const req = new NextRequest('https://llun.test/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          authorization: encodeFormBasic('post-client', 'secret')
        },
        body: multipartBody
      })

      const response = await POST(req)
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({
        error: 'invalid_request'
      })
      expect(mockAuthHandler).not.toHaveBeenCalled()
    })
  })
})
