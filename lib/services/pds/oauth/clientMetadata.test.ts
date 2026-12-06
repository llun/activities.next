import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import {
  getClientJwks,
  resetPdsOAuthClientCacheForTests,
  resolvePdsOAuthClient
} from './clientMetadata'
import { generateDpopKey } from './fixtures/testSupport'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: vi.fn()
}))

const CLIENT_ID = 'https://app.example/client-metadata.json'

const document = (overrides: Record<string, unknown> = {}) => ({
  client_id: CLIENT_ID,
  application_type: 'web',
  redirect_uris: ['https://app.example/callback'],
  response_types: ['code'],
  grant_types: ['authorization_code', 'refresh_token'],
  scope: 'atproto transition:generic',
  token_endpoint_auth_method: 'none',
  dpop_bound_access_tokens: true,
  ...overrides
})

const respond = (body: unknown, statusCode = 200) =>
  vi.mocked(safeRemoteFetch).mockResolvedValue({
    statusCode,
    body: typeof body === 'string' ? body : JSON.stringify(body)
  } as never)

describe('resolvePdsOAuthClient', () => {
  beforeEach(() => {
    resetPdsOAuthClientCacheForTests()
    vi.mocked(safeRemoteFetch).mockReset()
  })

  it('accepts a valid web client document', async () => {
    respond(document())
    await expect(resolvePdsOAuthClient(CLIENT_ID)).resolves.toMatchObject({
      clientId: CLIENT_ID
    })
  })

  it('caches a good document', async () => {
    respond(document())
    await resolvePdsOAuthClient(CLIENT_ID)
    await resolvePdsOAuthClient(CLIENT_ID)
    expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
  })

  it('refuses a document whose client_id differs from the URL', async () => {
    respond(document({ client_id: 'https://other.example/client.json' }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client without DPoP-bound tokens', async () => {
    respond(document({ dpop_bound_access_tokens: false }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client whose scope lacks atproto', async () => {
    respond(document({ scope: 'transition:generic' }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client without the authorization_code grant', async () => {
    respond(document({ grant_types: ['refresh_token'] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client whose response type is not code', async () => {
    respond(document({ response_types: ['token'] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client with no redirect URI', async () => {
    respond(document({ redirect_uris: [] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a web redirect URI that is not https', async () => {
    respond(document({ redirect_uris: ['http://app.example/callback'] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a native custom scheme that is not the reversed client host', async () => {
    const clientId = 'https://app.example.com/client-metadata.json'
    respond(
      document({
        client_id: clientId,
        application_type: 'native',
        redirect_uris: ['com.other.app:/callback']
      })
    )
    await expect(resolvePdsOAuthClient(clientId)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('accepts a native custom scheme that is the reversed client host', async () => {
    const clientId = 'https://app.example.com/client-metadata.json'
    respond(
      document({
        client_id: clientId,
        application_type: 'native',
        redirect_uris: ['com.example.app:/callback']
      })
    )
    await expect(resolvePdsOAuthClient(clientId)).resolves.toBeDefined()
  })

  it('refuses an unsupported token endpoint auth method', async () => {
    respond(document({ token_endpoint_auth_method: 'client_secret_basic' }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses private_key_jwt without a JWKS', async () => {
    respond(
      document({
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256'
      })
    )
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('fetches the document through safeRemoteFetch with redirects refused and a size cap', async () => {
    respond(document())
    await resolvePdsOAuthClient(CLIENT_ID)
    expect(safeRemoteFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        url: CLIENT_ID,
        maxRedirects: 0,
        maxBodyBytes: 64 * 1024
      })
    )
  })

  it('refuses a document without a client_id', async () => {
    respond(document({ client_id: undefined }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a redirect URI with a fragment', async () => {
    respond(document({ redirect_uris: ['https://app.example/callback#frag'] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a redirect URI with userinfo', async () => {
    respond(
      document({ redirect_uris: ['https://user:pass@app.example/callback'] })
    )
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a web redirect URI on another origin', async () => {
    respond(document({ redirect_uris: ['https://other.example/callback'] }))
    await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('keeps only public keys from a jwks_uri', async () => {
    const { jwk } = await generateDpopKey()
    respond(
      document({
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        jwks_uri: 'https://app.example/jwks.json'
      })
    )
    const client = await resolvePdsOAuthClient(CLIENT_ID)
    respond({
      keys: [
        { kty: 'oct', k: 'c2VjcmV0' },
        { ...jwk, d: 'private' },
        { ...jwk, kid: 'key-1' }
      ]
    })
    await expect(getClientJwks(client)).resolves.toEqual([
      { ...jwk, kid: 'key-1' }
    ])
  })

  it('resolves the loopback client without fetching', async () => {
    const client = await resolvePdsOAuthClient(
      'http://localhost?redirect_uri=http://127.0.0.1/callback&scope=atproto'
    )
    expect(client.metadata.redirect_uris).toEqual(['http://127.0.0.1/callback'])
    // consent.ts relies on this: a loopback client is a public native one.
    expect(client.metadata).toMatchObject({
      application_type: 'native',
      token_endpoint_auth_method: 'none'
    })
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['an http URL', 'http://app.example/client-metadata.json'],
    ['a fragment', 'https://app.example/client-metadata.json#frag'],
    ['an IP host', 'https://203.0.113.7/client-metadata.json']
  ])('refuses a client_id with %s before any fetch', async (_, clientId) => {
    respond(document({ client_id: clientId }))
    await expect(resolvePdsOAuthClient(clientId)).rejects.toMatchObject({
      error: 'invalid_client'
    })
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('answers invalid_client and logs when the document fetch fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('refused'))
      await expect(resolvePdsOAuthClient(CLIENT_ID)).rejects.toMatchObject({
        error: 'invalid_client'
      })
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: CLIENT_ID,
          err: expect.objectContaining({ message: 'refused' })
        })
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('logs and answers no keys when the jwks_uri fetch fails', async () => {
    respond(
      document({
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        jwks_uri: 'https://app.example/jwks.json'
      })
    )
    const client = await resolvePdsOAuthClient(CLIENT_ID)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('refused'))
      await expect(getClientJwks(client)).resolves.toEqual([])
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ clientId: CLIENT_ID })
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps only public keys from an inline JWKS', async () => {
    const { jwk } = await generateDpopKey()
    const client = {
      clientId: CLIENT_ID,
      metadata: {
        ...document({
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_signing_alg: 'ES256'
        }),
        jwks: {
          keys: [
            { ...jwk, kid: 'private-1', d: 'private' },
            { ...jwk, kid: 'key-1' }
          ]
        }
      }
    } as unknown as Awaited<ReturnType<typeof resolvePdsOAuthClient>>
    await expect(getClientJwks(client)).resolves.toEqual([
      { ...jwk, kid: 'key-1' }
    ])
  })

  it('reads the client keys from an inline JWKS', async () => {
    const { jwk } = await generateDpopKey()
    respond(
      document({
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        jwks: { keys: [{ ...jwk, kid: 'key-1' }] }
      })
    )
    const client = await resolvePdsOAuthClient(CLIENT_ID)
    await expect(getClientJwks(client)).resolves.toEqual([
      { ...jwk, kid: 'key-1' }
    ])
  })
})
