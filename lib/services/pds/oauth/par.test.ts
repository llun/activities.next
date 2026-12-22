import crypto from 'node:crypto'

import type { CreatePdsOAuthRequestParams } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'

import {
  TEST_DOMAIN,
  TEST_ISSUER,
  createRateLimitDatabase,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from './fixtures/testSupport'
import { handlePdsOAuthPar } from './par'
import {
  PdsPermissionSetError,
  PdsSpaceTypeError,
  resolvePdsPermissionSet,
  resolvePdsSpaceType
} from './permissionSets'

vi.mock('./permissionSets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./permissionSets')>()),
  resolvePdsPermissionSet: vi.fn(),
  resolvePdsSpaceType: vi.fn()
}))

const PAR_URL = `${TEST_ISSUER}/api/atproto-oauth/par`
const VERIFIER = 'a-very-long-code-verifier-for-pkce-tests-0123456789'
const CHALLENGE = crypto
  .createHash('sha256')
  .update(VERIFIER)
  .digest('base64url')
const CLIENT_ID =
  'http://localhost?redirect_uri=http://127.0.0.1/callback&scope=atproto'
const REDIRECT_URI = 'http://127.0.0.1/callback'

describe('handlePdsOAuthPar', () => {
  let database: Database
  let stored: CreatePdsOAuthRequestParams[]

  beforeEach(() => {
    setPdsOAuthEnv()
    stored = []
    database = {
      ...createRateLimitDatabase(),
      createPdsOAuthRequest: async (params: CreatePdsOAuthRequestParams) => {
        stored.push(params)
        return { ...params, createdAt: Date.now() } as never
      }
    } as unknown as Database
  })

  const params = (overrides: Record<string, string | null> = {}) => {
    const values: Record<string, string> = {
      client_id: CLIENT_ID,
      response_type: 'code',
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
      redirect_uri: REDIRECT_URI,
      scope: 'atproto',
      state: 'state-1'
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (value === null) delete values[key]
      else values[key] = value
    }
    return new URLSearchParams(values)
  }

  const run = async (overrides: Record<string, string | null> = {}) => {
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
      params: params(overrides),
      dpopProof: proof,
      method: 'POST',
      url: PAR_URL
    })
  }

  it('stores a valid request and answers its request_uri', async () => {
    const result = await run()
    expect(result.requestUri).toMatch(/^urn:ietf:params:oauth:request_uri:req-/)
    expect(result.expiresIn).toBe(300)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({
      domain: TEST_DOMAIN,
      clientId: CLIENT_ID,
      parameters: {
        response_type: 'code',
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        redirect_uri: REDIRECT_URI,
        scope: 'atproto',
        state: 'state-1'
      }
    })
  })

  it('refuses a request without PKCE', async () => {
    await expect(run({ code_challenge: null })).rejects.toMatchObject({
      error: 'invalid_request'
    })
  })

  it('refuses a PKCE method other than S256', async () => {
    await expect(run({ code_challenge_method: 'plain' })).rejects.toMatchObject(
      { error: 'invalid_request' }
    )
  })

  it('refuses a code_challenge that is not 43 base64url characters', async () => {
    await expect(run({ code_challenge: 'short' })).rejects.toMatchObject({
      error: 'invalid_request'
    })
  })

  it('refuses a dpop_jkt that does not match the proof', async () => {
    await expect(run({ dpop_jkt: 'another-jkt' })).rejects.toMatchObject({
      error: 'invalid_request'
    })
  })

  it('requires redirect_uri when the client has more than one', async () => {
    const clientId =
      'http://localhost?redirect_uri=http://127.0.0.1/a&redirect_uri=http://127.0.0.1/b&scope=atproto'
    await expect(
      run({ client_id: clientId, redirect_uri: null })
    ).rejects.toMatchObject({ error: 'invalid_request' })
  })

  it('refuses an unregistered redirect URI', async () => {
    await expect(
      run({ redirect_uri: 'http://127.0.0.1/other' })
    ).rejects.toMatchObject({ error: 'invalid_request' })
  })

  it('refuses a scope without atproto', async () => {
    await expect(run({ scope: 'transition:generic' })).rejects.toMatchObject({
      error: 'invalid_scope'
    })
  })

  describe('granular permissions', () => {
    const GRANULAR = [
      'atproto',
      'repo:app.bsky.feed.post?action=create',
      'rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview',
      'blob:image/*',
      'account:email',
      'identity:handle',
      'include:app.example.authBasic'
    ]
    const clientAllowing = (scopes: string[]) =>
      `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: scopes.join(' ')
      })}`

    afterEach(() => {
      vi.mocked(resolvePdsPermissionSet).mockReset()
    })

    it('accepts every kind of permission the client allows', async () => {
      vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
        type: 'permission-set',
        permissions: [
          {
            type: 'permission',
            resource: 'repo',
            collection: ['app.example.note']
          }
        ]
      })
      await expect(
        run({ client_id: clientAllowing(GRANULAR), scope: GRANULAR.join(' ') })
      ).resolves.toMatchObject({ requestUri: expect.any(String) })
      // The set is read once, here: what it grants now is what is granted.
      expect(stored[0].parameters).toMatchObject({
        scope: GRANULAR.join(' '),
        granted_scope: [...GRANULAR.slice(0, -1), 'repo:app.example.note'].join(
          ' '
        )
      })
      expect(resolvePdsPermissionSet).toHaveBeenCalledWith(
        'app.example.authBasic'
      )
    })

    it.each([
      ['space:', 'space:com.example.forum?action=read'],
      ['an unknown resource', 'files:everything'],
      ['an unreadable permission', 'repo:not a collection']
    ])('refuses %s', async (_label, value) => {
      const scopes = ['atproto', value]
      await expect(
        run({ client_id: clientAllowing(scopes), scope: scopes.join(' ') })
      ).rejects.toMatchObject({ error: 'invalid_scope' })
      expect(stored).toHaveLength(0)
    })

    it('refuses permissions too long for an access token', async () => {
      vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
        type: 'permission-set',
        permissions: Array.from({ length: 100 }, (_, i) => ({
          type: 'permission',
          resource: 'rpc',
          lxm: [`app.example.method${i}WithAQuiteLongDescriptiveName`],
          aud: '*'
        }))
      })
      const scopes = ['atproto', 'include:app.example.authBasic']
      await expect(
        run({ client_id: clientAllowing(scopes), scope: scopes.join(' ') })
      ).rejects.toMatchObject({ error: 'invalid_scope' })
      expect(stored).toHaveLength(0)
    })

    it.each([
      ['include:app.example.set', ''],
      ['include?nsid=app.example.set', ' in the query spelling']
    ])('refuses more than ten permission sets (%s…%s)', async (prefix) => {
      const scopes = [
        'atproto',
        ...Array.from({ length: 11 }, (_, i) => `${prefix}${i}`)
      ]
      await expect(
        run({ client_id: clientAllowing(scopes), scope: scopes.join(' ') })
      ).rejects.toMatchObject({ error: 'invalid_scope' })
      expect(resolvePdsPermissionSet).not.toHaveBeenCalled()
    })

    it('refuses a permission set that cannot be loaded', async () => {
      vi.mocked(resolvePdsPermissionSet).mockRejectedValue(
        new PdsPermissionSetError('app.example.authBasic')
      )
      const scopes = ['atproto', 'include:app.example.authBasic']
      await expect(
        run({ client_id: clientAllowing(scopes), scope: scopes.join(' ') })
      ).rejects.toMatchObject({
        error: 'invalid_scope',
        message: 'The permission set app.example.authBasic could not be loaded'
      })
      expect(stored).toHaveLength(0)
    })
  })

  describe('space: permissions', () => {
    const SPACE = 'space:com.example.bookmarks'
    const scopes = ['atproto', SPACE]
    const clientId = `http://localhost?${new URLSearchParams({
      redirect_uri: REDIRECT_URI,
      scope: scopes.join(' ')
    })}`

    afterEach(() => {
      vi.mocked(resolvePdsSpaceType).mockReset()
    })

    it('refuses space: while the domain has Spaces off, without loading the type', async () => {
      await expect(
        run({ client_id: clientId, scope: scopes.join(' ') })
      ).rejects.toMatchObject({
        error: 'invalid_scope',
        message: 'Permissioned spaces are not supported'
      })
      expect(resolvePdsSpaceType).not.toHaveBeenCalled()
      expect(stored).toHaveLength(0)
    })

    it('refuses the query spelling of space: while the domain has Spaces off', async () => {
      const query = ['atproto', 'space?spaceType=com.example.bookmarks'].join(
        ' '
      )
      const queryClient = `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: query
      })}`
      await expect(
        run({ client_id: queryClient, scope: query })
      ).rejects.toMatchObject({
        error: 'invalid_scope',
        message: 'Permissioned spaces are not supported'
      })
      expect(resolvePdsSpaceType).not.toHaveBeenCalled()
      expect(stored).toHaveLength(0)
    })

    it('stores the query spelling of space: in its space: spelling', async () => {
      setPdsOAuthEnv({ spaces: { enabled: true } })
      vi.mocked(resolvePdsSpaceType).mockResolvedValue({
        type: 'space',
        collections: ['com.example.bookmark']
      })
      const query = ['atproto', 'space?spaceType=com.example.bookmarks'].join(
        ' '
      )
      const queryClient = `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: query
      })}`
      await run({ client_id: queryClient, scope: query })
      expect(stored[0].parameters).toMatchObject({
        granted_scope:
          'atproto space:com.example.bookmarks?collection=com.example.bookmark'
      })
    })

    it('signs in an app whose permission set carries a space permission it cannot have', async () => {
      setPdsOAuthEnv({ spaces: { enabled: true } })
      vi.mocked(resolvePdsPermissionSet).mockResolvedValue({
        type: 'permission-set',
        permissions: [
          {
            type: 'permission',
            resource: 'space',
            spaceType: 'app.example.list',
            authority: 'did:plc:someoneelse'
          },
          {
            type: 'permission',
            resource: 'space',
            spaceType: 'app.example.missing'
          },
          {
            type: 'permission',
            resource: 'repo',
            collection: ['app.example.item']
          }
        ]
      })
      vi.mocked(resolvePdsSpaceType).mockRejectedValue(
        new PdsSpaceTypeError('app.example.missing')
      )
      const setScope = 'atproto include:app.example.authBasic'
      const setClient = `http://localhost?${new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: setScope
      })}`
      await expect(
        run({ client_id: setClient, scope: setScope })
      ).resolves.toMatchObject({ requestUri: expect.any(String) })
      expect(stored[0].parameters).toMatchObject({
        granted_scope: 'atproto repo:app.example.item'
      })
      vi.mocked(resolvePdsPermissionSet).mockReset()
    })

    it('refuses space: when the spaces value is malformed', async () => {
      setPdsOAuthEnv({ spaces: 'yes' })
      await expect(
        run({ client_id: clientId, scope: scopes.join(' ') })
      ).rejects.toMatchObject({ error: 'invalid_scope' })
    })

    it('accepts space: with Spaces on, granting the type’s collections and storing its title', async () => {
      // On for the domain; which accounts may use it is decided later.
      setPdsOAuthEnv({ spaces: { enabled: true } })
      vi.mocked(resolvePdsSpaceType).mockResolvedValue({
        type: 'space',
        title: 'Bookmarks',
        collections: ['com.example.bookmark']
      })
      await expect(
        run({ client_id: clientId, scope: scopes.join(' ') })
      ).resolves.toMatchObject({ requestUri: expect.any(String) })
      expect(stored[0].parameters).toMatchObject({
        scope: scopes.join(' '),
        granted_scope:
          'atproto space:com.example.bookmarks?collection=com.example.bookmark',
        space_titles: { 'com.example.bookmarks': 'Bookmarks' }
      })
    })

    it.each([
      [
        'more than ten named authorities',
        Array.from(
          { length: 11 },
          (_, i) => `space:com.example.bookmarks?authority=did:plc:a${i}`
        )
      ],
      [
        'an authority DID over 512 characters',
        [`space:*?authority=${'did:web:'.padEnd(513, 'a')}`]
      ],
      [
        'more than ten space types',
        Array.from({ length: 11 }, (_, i) => `space:com.example.type${i}`)
      ]
    ])('refuses %s without loading any type', async (_label, values) => {
      setPdsOAuthEnv({ spaces: { enabled: true } })
      const requested = ['atproto', ...values]
      await expect(
        run({
          client_id: `http://localhost?${new URLSearchParams({
            redirect_uri: REDIRECT_URI,
            scope: requested.join(' ')
          })}`,
          scope: requested.join(' ')
        })
      ).rejects.toMatchObject({ error: 'invalid_scope' })
      expect(resolvePdsSpaceType).not.toHaveBeenCalled()
      expect(stored).toHaveLength(0)
    })

    it('refuses a bare space: whose type cannot be loaded', async () => {
      setPdsOAuthEnv({ spaces: { enabled: true } })
      vi.mocked(resolvePdsSpaceType).mockRejectedValue(
        new PdsSpaceTypeError('com.example.bookmarks')
      )
      await expect(
        run({ client_id: clientId, scope: scopes.join(' ') })
      ).rejects.toMatchObject({
        error: 'invalid_scope',
        message: 'The space type com.example.bookmarks could not be loaded'
      })
      expect(stored).toHaveLength(0)
    })
  })

  it('refuses a scope the client may not ask for', async () => {
    await expect(
      run({ scope: 'atproto transition:generic' })
    ).rejects.toMatchObject({ error: 'invalid_scope' })
  })

  it('refuses a request without state', async () => {
    await expect(run({ state: null })).rejects.toMatchObject({
      error: 'invalid_request'
    })
  })

  it('caps state at 2048 characters', async () => {
    await expect(run({ state: 's'.repeat(2048) })).resolves.toMatchObject({
      requestUri: expect.any(String)
    })
    await expect(run({ state: 's'.repeat(2049) })).rejects.toMatchObject({
      error: 'invalid_request',
      message: 'state is too long'
    })
  })

  it('caps login_hint at 2048 characters', async () => {
    await expect(run({ login_hint: 'h'.repeat(2048) })).resolves.toMatchObject({
      requestUri: expect.any(String)
    })
    await expect(run({ login_hint: 'h'.repeat(2049) })).rejects.toMatchObject({
      error: 'invalid_request',
      message: 'login_hint is too long'
    })
  })

  it('refuses a request without a DPoP proof', async () => {
    await expect(
      handlePdsOAuthPar({
        database,
        domain: TEST_DOMAIN,
        issuer: TEST_ISSUER,
        params: params(),
        dpopProof: null,
        method: 'POST',
        url: PAR_URL
      })
    ).rejects.toMatchObject({ error: 'invalid_dpop_proof' })
  })
})
