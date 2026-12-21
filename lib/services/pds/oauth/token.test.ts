import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import crypto from 'node:crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  TEST_DOMAIN as STUB_DOMAIN,
  TEST_PASSWORD_HASH
} from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import {
  TEST_DOMAIN,
  TEST_ISSUER,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from './fixtures/testSupport'
import { handlePdsOAuthPar, parsePdsOAuthRequestUri } from './par'
import {
  PdsPermissionSetError,
  resolvePdsPermissionSet,
  resolvePdsSpaceType
} from './permissionSets'
import { handlePdsOAuthToken } from './token'

vi.mock('./permissionSets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./permissionSets')>()),
  resolvePdsPermissionSet: vi.fn(),
  resolvePdsSpaceType: vi.fn()
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: vi.fn()
}))

const PAR_URL = `${TEST_ISSUER}/api/atproto-oauth/par`
const TOKEN_URL = `${TEST_ISSUER}/api/atproto-oauth/token`
const VERIFIER = 'a-very-long-code-verifier-for-pkce-tests-0123456789'
const CHALLENGE = crypto
  .createHash('sha256')
  .update(VERIFIER)
  .digest('base64url')
const LOOPBACK_CLIENT =
  'http://localhost?redirect_uri=http://127.0.0.1/callback&scope=atproto'
const REDIRECT_URI = 'http://127.0.0.1/callback'
const CONFIDENTIAL_CLIENT = 'https://app.example/client-metadata.json'
const WEB_REDIRECT_URI = 'https://app.example/callback'

const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

const CLIENT_ASSERTION_TYPE =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'

const mockClientDocument = (
  clientId: string,
  overrides: Record<string, unknown> = {}
) =>
  vi.mocked(safeRemoteFetch).mockResolvedValue({
    statusCode: 200,
    body: JSON.stringify({
      client_id: clientId,
      application_type: 'web',
      redirect_uris: [WEB_REDIRECT_URI],
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
      scope: 'atproto transition:generic',
      token_endpoint_auth_method: 'none',
      dpop_bound_access_tokens: true,
      ...overrides
    })
  } as never)

describe('handlePdsOAuthToken', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS
  const originalKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  let did: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    setPdsOAuthEnv()
    await database.createAccount({
      email: `oauth@${STUB_DOMAIN}`,
      username: 'oauth',
      passwordHash: TEST_PASSWORD_HASH,
      domain: STUB_DOMAIN,
      privateKey: 'priv-oauth',
      publicKey: 'pub-oauth'
    })
    const actor = await database.getActorFromUsername({
      username: 'oauth',
      domain: STUB_DOMAIN
    })
    if (!actor) throw new Error('Missing actor')
    did = 'did:plc:oauth'
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key-oauth',
      signingKeyDid: 'did:key:zQ3shoauth',
      status: 'active'
    })
  })

  beforeEach(() => {
    setPdsOAuthEnv()
    vi.mocked(safeRemoteFetch).mockReset()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', originalPds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', originalKeys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  const parParams = (clientId: string, extra: Record<string, string> = {}) =>
    new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
      redirect_uri: REDIRECT_URI,
      scope: 'atproto',
      state: 'state-1',
      ...extra
    })

  const startFlow = async ({
    clientId = LOOPBACK_CLIENT,
    extra = {},
    accountDid = did
  }: {
    clientId?: string
    extra?: Record<string, string>
    accountDid?: string
  } = {}) => {
    const key = await generateDpopKey()
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: PAR_URL,
      nonce: currentDpopNonce()
    })
    const par = await handlePdsOAuthPar({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: parParams(clientId, extra),
      dpopProof: proof,
      method: 'POST',
      url: PAR_URL
    })
    const requestId = parsePdsOAuthRequestUri(par.requestUri)!
    const code = `${requestId}.${crypto.randomBytes(16).toString('base64url')}`
    // What consent does: record the approval, then issue the code.
    await database.upsertPdsOAuthAuthorizedClient({
      did: accountDid,
      clientId,
      scope: extra.scope ?? 'atproto'
    })
    await database.authorizePdsOAuthRequest({
      id: requestId,
      did: accountDid,
      codeHash: hash(code),
      codeExpiresAt: Date.now() + 60_000
    })
    return { key, requestId, code }
  }

  const exchange = async ({
    key,
    code,
    clientId = LOOPBACK_CLIENT,
    verifier = VERIFIER,
    redirectUri = REDIRECT_URI,
    extra = {}
  }: {
    key: Awaited<ReturnType<typeof generateDpopKey>>
    code: string
    clientId?: string
    verifier?: string
    redirectUri?: string
    extra?: Record<string, string>
  }) => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: TOKEN_URL,
      nonce: currentDpopNonce()
    })
    return handlePdsOAuthToken({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        ...extra
      }),
      dpopProof: proof,
      method: 'POST',
      url: TOKEN_URL
    })
  }

  const refresh = async ({
    key,
    refreshToken,
    clientId = LOOPBACK_CLIENT,
    extra = {}
  }: {
    key: Awaited<ReturnType<typeof generateDpopKey>>
    refreshToken: string
    clientId?: string
    extra?: Record<string, string>
  }) => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: TOKEN_URL,
      nonce: currentDpopNonce()
    })
    return handlePdsOAuthToken({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        ...extra
      }),
      dpopProof: proof,
      method: 'POST',
      url: TOKEN_URL
    })
  }

  const confidentialAssertion = async (
    clientId: string,
    {
      signingAlg = 'ES256',
      assertionAlg = 'ES256',
      iat,
      exp
    }: {
      signingAlg?: string
      assertionAlg?: string
      iat?: number
      exp?: number
    } = {}
  ) => {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    const jwk = await exportJWK(publicKey)
    mockClientDocument(clientId, {
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: signingAlg,
      jwks: { keys: [{ ...jwk, kid: 'client-key' }] }
    })
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      iss: clientId,
      sub: clientId,
      aud: TEST_ISSUER,
      iat: iat ?? now,
      exp: exp ?? now + 30,
      jti: crypto.randomUUID()
    })
      .setProtectedHeader({ alg: assertionAlg, kid: 'client-key' })
      .sign(privateKey)
  }

  const parWithAssertion = async (clientId: string, assertion: string) => {
    const key = await generateDpopKey()
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: PAR_URL,
      nonce: currentDpopNonce()
    })
    return handlePdsOAuthPar({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: parParams(clientId, {
        redirect_uri: WEB_REDIRECT_URI,
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        client_assertion: assertion
      }),
      dpopProof: proof,
      method: 'POST',
      url: PAR_URL
    })
  }

  it('exchanges a code for a DPoP-bound access token and a refresh token', async () => {
    const { key, requestId, code } = await startFlow()
    const result = await exchange({ key, code })

    expect(result).toMatchObject({
      token_type: 'DPoP',
      expires_in: 3600,
      scope: 'atproto',
      sub: did
    })
    expect(result.refresh_token.startsWith(`${requestId}.`)).toBe(true)

    const session = await database.getPdsOAuthSession({ id: requestId })
    expect(session).toMatchObject({
      did,
      domain: TEST_DOMAIN,
      clientId: LOOPBACK_CLIENT,
      scope: 'atproto',
      dpopJkt: key.jkt,
      refreshTokenHash: hash(result.refresh_token)
    })
    const authorized = await database.getPdsOAuthAuthorizedClient({
      did,
      clientId: LOOPBACK_CLIENT
    })
    expect(authorized?.scope).toBe('atproto')
  })

  it('grants a permission set as PAR read it, however it changes later', async () => {
    const scope = 'atproto include:app.example.authBasic'
    const granted = 'atproto repo:app.example.post?action=create'
    const clientId = `http://localhost?${new URLSearchParams({
      redirect_uri: REDIRECT_URI,
      scope
    })}`
    vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
      type: 'permission-set',
      permissions: [
        {
          type: 'permission',
          resource: 'repo',
          collection: ['app.example.post'],
          action: ['create']
        }
      ]
    })
    const { key, requestId, code } = await startFlow({
      clientId,
      extra: { scope }
    })
    // What consent records: the permissions shown, not the set's name.
    await database.upsertPdsOAuthAuthorizedClient({
      did,
      clientId,
      scope: granted
    })
    // The exchange never reads the set again: one that can't be loaded now
    // still gives the session what was shown.
    vi.mocked(resolvePdsPermissionSet).mockRejectedValue(
      new PdsPermissionSetError('app.example.authBasic')
    )
    const result = await exchange({ key, code, clientId })
    expect(result.scope).toBe(granted)
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.toMatchObject({ scope: granted })
    const refreshed = await refresh({
      key,
      refreshToken: result.refresh_token,
      clientId
    })
    expect(refreshed.scope).toBe(granted)
  })

  describe('space: permissions', () => {
    const scope = 'atproto space:com.example.bookmarks'
    const granted =
      'atproto space:com.example.bookmarks?collection=com.example.bookmark'
    const clientId = `http://localhost?${new URLSearchParams({
      redirect_uri: REDIRECT_URI,
      scope
    })}`

    const flowWithSpaces = async (allowDids: string[]) => {
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids } })
      vi.mocked(resolvePdsSpaceType).mockResolvedValue({
        type: 'space',
        title: 'Bookmarks',
        collections: ['com.example.bookmark']
      })
      const flow = await startFlow({ clientId, extra: { scope } })
      await database.upsertPdsOAuthAuthorizedClient({
        did,
        clientId,
        scope: granted
      })
      return flow
    }

    it('resolves authority=self to the account at the code exchange, and keeps it on refresh', async () => {
      const { key, requestId, code } = await flowWithSpaces([did])
      const result = await exchange({ key, code, clientId })
      const resolved = `atproto space:com.example.bookmarks?authority=${did}&collection=com.example.bookmark`
      expect(result.scope).toBe(resolved)
      await expect(
        database.getPdsOAuthSession({ id: requestId })
      ).resolves.toMatchObject({ scope: resolved })
      const refreshed = await refresh({
        key,
        refreshToken: result.refresh_token,
        clientId
      })
      expect(refreshed.scope).toBe(resolved)

      // Spaces turned off since: new tokens carry no space: permission.
      setPdsOAuthEnv()
      const again = await refresh({
        key,
        refreshToken: refreshed.refresh_token,
        clientId
      })
      expect(again.scope).toBe('atproto')
    })

    it('drops space: on refresh once the account is taken off allowDids', async () => {
      const { key, code } = await flowWithSpaces([did])
      const result = await exchange({ key, code, clientId })
      expect(result.scope).toContain('space:')
      setPdsOAuthEnv({
        spaces: { enabled: true, allowDids: ['did:plc:someoneelse'] }
      })
      const refreshed = await refresh({
        key,
        refreshToken: result.refresh_token,
        clientId
      })
      expect(refreshed.scope).toBe('atproto')
    })

    it.each([
      ['issues no space: when resolving self would pass the limit', 'a', true],
      [
        'refuses as no longer allowed when the shorter scope is not approved either',
        'b',
        false
      ]
    ])('%s', async (_label, name, approved) => {
      const longDid = `did:web:${name.repeat(120)}.example`
      await database.createAccount({
        email: `longdid${name}@${STUB_DOMAIN}`,
        username: `longdid${name}`,
        passwordHash: TEST_PASSWORD_HASH,
        domain: STUB_DOMAIN,
        privateKey: `priv-longdid${name}`,
        publicKey: `pub-longdid${name}`
      })
      const actor = await database.getActorFromUsername({
        username: `longdid${name}`,
        domain: STUB_DOMAIN
      })
      if (!actor) throw new Error('Missing actor')
      await database.createPdsRepo({
        did: longDid,
        actorId: actor.id,
        domain: TEST_DOMAIN,
        signingKey: `v1:key-longdid${name}`,
        signingKeyDid: `did:key:zQ3shlongdid${name}`,
        status: 'active'
      })
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [longDid] } })
      // Collections that bring the granted scope just under the limit.
      const prefix = 'atproto space:com.example.big?'
      const collections: string[] = []
      while (
        `${prefix}${[...collections, 'collection=com.example.c0000'].join('&')}`
          .length <= 4096
      ) {
        collections.push(
          `collection=com.example.c${String(collections.length).padStart(4, '0')}`
        )
      }
      vi.mocked(resolvePdsSpaceType).mockResolvedValue({
        type: 'space',
        collections: collections.map(
          (value) =>
            value.slice('collection='.length) as `${string}.${string}.${string}`
        )
      })
      const bigScope = 'atproto space:com.example.big'
      const bigClient = `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: bigScope
      })}`
      const { key, requestId, code } = await startFlow({
        clientId: bigClient,
        extra: { scope: bigScope },
        accountDid: longDid
      })
      const request = await database.getPdsOAuthRequest({ id: requestId })
      const granted = String(request?.parameters.granted_scope)
      expect(granted.length).toBeLessThanOrEqual(4096)
      // What consent records: the permissions shown, or (not approved) an
      // approval that covers neither scope.
      await database.upsertPdsOAuthAuthorizedClient({
        did: longDid,
        clientId: bigClient,
        scope: approved ? granted : 'transition:generic'
      })
      const warn = vi.spyOn(logger, 'warn')
      // The resolved space: would pass the limit: the token goes without it.
      const exchanged = exchange({ key, code, clientId: bigClient })
      if (approved) {
        const result = await exchanged
        expect(result.scope).toBe('atproto')
        await expect(
          database.getPdsOAuthSession({ id: requestId })
        ).resolves.toMatchObject({ scope: 'atproto' })
      } else {
        await expect(exchanged).rejects.toMatchObject({
          error: 'invalid_grant',
          message: 'The app is no longer allowed for this account'
        })
      }
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('space permissions left out'),
          clientId: bigClient
        })
      )
      warn.mockRestore()
    })

    it('issues no space: to an account allowed after it consented, instead of failing', async () => {
      const { key, requestId, code } = await flowWithSpaces([
        'did:plc:someoneelse'
      ])
      // What consent records for an account Spaces did not allow then.
      await database.upsertPdsOAuthAuthorizedClient({
        did,
        clientId,
        scope: 'atproto'
      })
      // Allowed within the code's minute.
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [did] } })
      const result = await exchange({ key, code, clientId })
      expect(result.scope).toBe('atproto')
      await expect(
        database.getPdsOAuthSession({ id: requestId })
      ).resolves.toMatchObject({ scope: 'atproto' })
    })

    it('still refuses a code whose approval misses a permission that is not space:', async () => {
      const mixed = 'atproto repo:app.example.note space:com.example.bookmarks'
      const mixedClient = `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: mixed
      })}`
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [did] } })
      vi.mocked(resolvePdsSpaceType).mockResolvedValue({
        type: 'space',
        collections: ['com.example.bookmark']
      })
      const { key, requestId, code } = await startFlow({
        clientId: mixedClient,
        extra: { scope: mixed }
      })
      await database.upsertPdsOAuthAuthorizedClient({
        did,
        clientId: mixedClient,
        scope: 'atproto'
      })
      await expect(
        exchange({ key, code, clientId: mixedClient })
      ).rejects.toMatchObject({
        error: 'invalid_grant',
        message: 'The app is no longer allowed for this account'
      })
      await expect(
        database.getPdsOAuthSession({ id: requestId })
      ).resolves.toBeNull()
    })

    it('drops space: for an account the domain does not allow', async () => {
      const { key, requestId, code } = await flowWithSpaces([
        'did:plc:someoneelse'
      ])
      const result = await exchange({ key, code, clientId })
      expect(result.scope).toBe('atproto')
      await expect(
        database.getPdsOAuthSession({ id: requestId })
      ).resolves.toMatchObject({ scope: 'atproto' })
    })
  })

  it('ends the session when a code is reused', async () => {
    const { key, requestId, code } = await startFlow()
    await exchange({ key, code })
    await expect(exchange({ key, code })).rejects.toMatchObject({
      error: 'invalid_grant'
    })
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.toBeNull()
  })

  it('keeps the session when a reused code comes with another DPoP key', async () => {
    const { key, requestId, code } = await startFlow()
    await exchange({ key, code })
    const otherKey = await generateDpopKey()
    await expect(exchange({ key: otherKey, code })).rejects.toMatchObject({
      error: 'invalid_grant'
    })
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.not.toBeNull()
  })

  it('keeps the session when another client presents a reused code', async () => {
    const { key, requestId, code } = await startFlow()
    await exchange({ key, code })
    const otherClient = 'https://app.example/other-client.json'
    mockClientDocument(otherClient)
    await expect(
      exchange({
        key,
        code,
        clientId: otherClient,
        redirectUri: WEB_REDIRECT_URI
      })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.not.toBeNull()
  })

  it.each([
    ['42 characters', 'v'.repeat(42)],
    ['129 characters', 'v'.repeat(129)],
    ['an illegal character', `${'v'.repeat(42)}+`]
  ])(
    'refuses a code_verifier of %s even when its S256 matches',
    async (_, verifier) => {
      const { key, code } = await startFlow({
        extra: { code_challenge: hash(verifier) }
      })
      await expect(exchange({ key, code, verifier })).rejects.toMatchObject({
        error: 'invalid_grant',
        message: 'Invalid code_verifier'
      })
    }
  )

  it('answers a database failure during the account check with the error, not invalid_grant', async () => {
    const { key, code } = await startFlow()
    const spy = vi
      .spyOn(database, 'getPdsRepo')
      .mockRejectedValueOnce(new Error('database unavailable'))
    try {
      const failure = await exchange({ key, code }).catch((error) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure.message).toBe('database unavailable')
      expect(failure).not.toHaveProperty('error')
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses a PKCE verifier that does not match', async () => {
    const { key, code } = await startFlow()
    await expect(
      exchange({
        key,
        code,
        verifier: 'another-verifier-that-is-long-enough-to-pass-the-shape-check'
      })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a code_verifier that is not 43-128 unreserved characters', async () => {
    const { key, code } = await startFlow()
    await expect(
      exchange({ key, code, verifier: 'short' })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a redirect URI that does not match the request', async () => {
    const { key, code } = await startFlow()
    await expect(
      exchange({ key, code, redirectUri: 'http://127.0.0.1/other' })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a DPoP key that does not match the request', async () => {
    const { code } = await startFlow()
    const otherKey = await generateDpopKey()
    await expect(exchange({ key: otherKey, code })).rejects.toMatchObject({
      error: 'invalid_grant'
    })
  })

  it('rotates the refresh token', async () => {
    const { key, code } = await startFlow()
    const first = await exchange({ key, code })
    const second = await refresh({ key, refreshToken: first.refresh_token })
    expect(second.refresh_token).not.toBe(first.refresh_token)
    expect(second.access_token).not.toBe(first.access_token)
  })

  it('answers a database failure during a refresh with the error and keeps the refresh token', async () => {
    const { key, code } = await startFlow()
    const first = await exchange({ key, code })
    const spy = vi
      .spyOn(database, 'getPdsRepo')
      .mockRejectedValueOnce(new Error('database unavailable'))
    try {
      const failure = await refresh({
        key,
        refreshToken: first.refresh_token
      }).catch((error) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure.message).toBe('database unavailable')
      expect(failure).not.toHaveProperty('error')
    } finally {
      spy.mockRestore()
    }
    const second = await refresh({ key, refreshToken: first.refresh_token })
    expect(second.refresh_token).not.toBe(first.refresh_token)
  })

  it('ends the session when a rotated refresh token is reused', async () => {
    const { key, requestId, code } = await startFlow()
    const first = await exchange({ key, code })
    await refresh({ key, refreshToken: first.refresh_token })
    await expect(
      refresh({ key, refreshToken: first.refresh_token })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.toBeNull()
  })

  it('refuses a refresh with another DPoP key', async () => {
    const { key, code } = await startFlow()
    const first = await exchange({ key, code })
    const otherKey = await generateDpopKey()
    await expect(
      refresh({ key: otherKey, refreshToken: first.refresh_token })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('gives a public client a two-week session', async () => {
    const { key, requestId, code } = await startFlow()
    const before = Date.now()
    await exchange({ key, code })
    const session = await database.getPdsOAuthSession({ id: requestId })
    const twoWeeks = 14 * 24 * 60 * 60 * 1000
    expect(session!.expiresAt).toBeGreaterThanOrEqual(before + twoWeeks - 1000)
    expect(session!.refreshExpiresAt).toBe(session!.expiresAt)
  })

  it('gives a confidential client a two-year session and a three-month refresh token', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    const jwk = await exportJWK(publicKey)
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({
        client_id: CONFIDENTIAL_CLIENT,
        application_type: 'web',
        redirect_uris: [WEB_REDIRECT_URI],
        response_types: ['code'],
        grant_types: ['authorization_code', 'refresh_token'],
        scope: 'atproto',
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        jwks: { keys: [{ ...jwk, kid: 'client-key' }] },
        dpop_bound_access_tokens: true
      })
    } as never)

    const assertion = async () =>
      new SignJWT({
        iss: CONFIDENTIAL_CLIENT,
        sub: CONFIDENTIAL_CLIENT,
        aud: TEST_ISSUER,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 30,
        jti: crypto.randomUUID()
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'client-key' })
        .sign(privateKey)

    const key = await generateDpopKey()
    const parProof = await makeDpopProof({
      key,
      method: 'POST',
      url: PAR_URL,
      nonce: currentDpopNonce()
    })
    const par = await handlePdsOAuthPar({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: parParams(CONFIDENTIAL_CLIENT, {
        redirect_uri: WEB_REDIRECT_URI,
        client_assertion_type:
          'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await assertion()
      }),
      dpopProof: parProof,
      method: 'POST',
      url: PAR_URL
    })
    const requestId = parsePdsOAuthRequestUri(par.requestUri)!
    const code = `${requestId}.${crypto.randomBytes(16).toString('base64url')}`
    await database.upsertPdsOAuthAuthorizedClient({
      did,
      clientId: CONFIDENTIAL_CLIENT,
      scope: 'atproto'
    })
    await database.authorizePdsOAuthRequest({
      id: requestId,
      did,
      codeHash: hash(code),
      codeExpiresAt: Date.now() + 60_000
    })

    const before = Date.now()
    await exchange({
      key,
      code,
      clientId: CONFIDENTIAL_CLIENT,
      redirectUri: WEB_REDIRECT_URI,
      extra: {
        client_assertion_type:
          'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await assertion()
      }
    })
    const session = await database.getPdsOAuthSession({ id: requestId })
    const twoYears = 2 * 365 * 24 * 60 * 60 * 1000
    const threeMonths = 90 * 24 * 60 * 60 * 1000
    expect(session!.expiresAt).toBeGreaterThanOrEqual(before + twoYears - 1000)
    expect(session!.refreshExpiresAt).toBeGreaterThanOrEqual(
      before + threeMonths - 1000
    )
    expect(session!.refreshExpiresAt).toBeLessThan(session!.expiresAt)
  })

  it('keeps the session when a reused refresh token comes with another DPoP key', async () => {
    const { key, requestId, code } = await startFlow()
    const first = await exchange({ key, code })
    await refresh({ key, refreshToken: first.refresh_token })
    const otherKey = await generateDpopKey()
    await expect(
      refresh({ key: otherKey, refreshToken: first.refresh_token })
    ).rejects.toMatchObject({ error: 'invalid_grant' })
    await expect(
      database.getPdsOAuthSession({ id: requestId })
    ).resolves.not.toBeNull()
  })

  it('refuses a code exchange when the account is turned off', async () => {
    const { key, code } = await startFlow()
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    try {
      await expect(exchange({ key, code })).rejects.toMatchObject({
        error: 'invalid_grant'
      })
    } finally {
      await database.updatePdsRepoStatus({ did, status: 'active' })
    }
  })

  it('refuses a refresh when the account is turned off', async () => {
    const { key, code } = await startFlow()
    const first = await exchange({ key, code })
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    try {
      await expect(
        refresh({ key, refreshToken: first.refresh_token })
      ).rejects.toMatchObject({ error: 'invalid_grant' })
    } finally {
      await database.updatePdsRepoStatus({ did, status: 'active' })
    }
  })

  it('does not spend a client assertion on a DPoP nonce retry', async () => {
    const clientId = 'https://app.example/par-retry.json'
    const assertion = await confidentialAssertion(clientId)
    const key = await generateDpopKey()
    const staleProof = await makeDpopProof({
      key,
      method: 'POST',
      url: PAR_URL,
      nonce: 'stale-nonce'
    })
    await expect(
      handlePdsOAuthPar({
        database,
        domain: TEST_DOMAIN,
        issuer: TEST_ISSUER,
        params: parParams(clientId, {
          redirect_uri: WEB_REDIRECT_URI,
          client_assertion_type: CLIENT_ASSERTION_TYPE,
          client_assertion: assertion
        }),
        dpopProof: staleProof,
        method: 'POST',
        url: PAR_URL
      })
    ).rejects.toMatchObject({ error: 'use_dpop_nonce' })

    await expect(parWithAssertion(clientId, assertion)).resolves.toMatchObject({
      requestUri: expect.any(String)
    })
  })

  it('refuses a client assertion whose alg differs from the metadata', async () => {
    const clientId = 'https://app.example/alg-mismatch.json'
    const assertion = await confidentialAssertion(clientId, {
      signingAlg: 'ES256K',
      assertionAlg: 'ES256'
    })
    await expect(parWithAssertion(clientId, assertion)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client assertion whose exp is not after iat', async () => {
    const clientId = 'https://app.example/exp-iat.json'
    const now = Math.floor(Date.now() / 1000)
    const assertion = await confidentialAssertion(clientId, {
      iat: now + 20,
      exp: now + 20
    })
    await expect(parWithAssertion(clientId, assertion)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('refuses a client assertion issued more than 30 seconds in the future', async () => {
    const clientId = 'https://app.example/future-iat.json'
    const now = Math.floor(Date.now() / 1000)
    const assertion = await confidentialAssertion(clientId, {
      iat: now + 60,
      exp: now + 90
    })
    await expect(parWithAssertion(clientId, assertion)).rejects.toMatchObject({
      error: 'invalid_client'
    })
  })

  it('makes no session when the approval no longer covers the code', async () => {
    const { key, requestId, code } = await startFlow()
    // The approval no longer covers what the code grants (as after Sign out
    // and a narrower approval since): no session is made.
    await database.upsertPdsOAuthAuthorizedClient({
      did,
      clientId: LOOPBACK_CLIENT,
      scope: 'transition:generic'
    })
    await expect(exchange({ key, code })).rejects.toMatchObject({
      error: 'invalid_grant'
    })
    expect(await database.getPdsOAuthSession({ id: requestId })).toBeNull()
  })

  it('refuses the code when Sign out ran before the exchange', async () => {
    const { key, code } = await startFlow()
    await database.deletePdsOAuthAuthorizedClient({
      did,
      clientId: LOOPBACK_CLIENT
    })
    await expect(exchange({ key, code })).rejects.toMatchObject({
      error: 'invalid_grant'
    })
  })
})
