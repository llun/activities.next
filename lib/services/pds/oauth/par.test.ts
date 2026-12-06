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

  it('refuses an unsupported scope with the granular-permissions message', async () => {
    await expect(
      run({ scope: 'atproto repo:app.bsky.feed.post' })
    ).rejects.toMatchObject({
      error: 'invalid_scope',
      message: 'Granular permissions are not supported yet'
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
