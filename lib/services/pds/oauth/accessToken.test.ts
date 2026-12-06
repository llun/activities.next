import crypto from 'node:crypto'

import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getEnvDomains } from '@/lib/services/domains/envDomains'
import {
  TEST_DOMAIN as STUB_DOMAIN,
  TEST_PASSWORD_HASH
} from '@/lib/stub/const'

import {
  signOAuthAccessToken,
  verifyOAuthAccessToken,
  verifyPdsOAuthResourceRequest
} from './accessToken'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from './fixtures/testSupport'

vi.mock('@/lib/services/domains/envDomains', () => ({
  getEnvDomains: vi.fn(() => ({ primary: null, trusted: [], wildcards: [] }))
}))

const CLIENT_ID = 'https://app.example/client-metadata.json'
const AUDIENCE = `did:web:pds.${TEST_DOMAIN}`
const PATH = '/xrpc/app.bsky.feed.getTimeline'
const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

describe('OAuth access tokens', () => {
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
      email: `token@${STUB_DOMAIN}`,
      username: 'token',
      passwordHash: TEST_PASSWORD_HASH,
      domain: STUB_DOMAIN,
      privateKey: 'priv-token',
      publicKey: 'pub-token'
    })
    const actor = await database.getActorFromUsername({
      username: 'token',
      domain: STUB_DOMAIN
    })
    if (!actor) throw new Error('Missing actor')
    did = 'did:plc:token'
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key-token',
      signingKeyDid: 'did:key:zQ3shtoken',
      status: 'active'
    })
  })

  beforeEach(() => {
    setPdsOAuthEnv()
    vi.mocked(getEnvDomains).mockReturnValue({
      primary: TEST_DOMAIN,
      trusted: [],
      wildcards: []
    })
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

  const createSession = async (
    id: string,
    sessionJkt: string,
    { domain = TEST_DOMAIN, scope = 'atproto' } = {}
  ) => {
    const now = Date.now()
    await database.createPdsOAuthSession({
      id,
      did,
      domain,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      scope,
      dpopJkt: sessionJkt,
      refreshTokenHash: hash(`${id}.refresh`),
      refreshExpiresAt: now + 60_000,
      expiresAt: now + 60_000
    })
  }

  const sign = (sessionId: string, jkt: string, now = Date.now()) =>
    signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer: TEST_ISSUER,
      audience: AUDIENCE,
      did,
      scope: 'atproto',
      clientId: CLIENT_ID,
      sessionId,
      jkt,
      now
    })

  it('verifies a token it signed', async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-ok', jkt)
    const token = sign('req-token-ok', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).resolves.toMatchObject({
      iss: TEST_ISSUER,
      aud: AUDIENCE,
      sub: did,
      client_id: CLIENT_ID,
      sid: 'req-token-ok',
      cnf: { jkt }
    })
  })

  it('refuses an expired token', async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-expired', jkt)
    const token = sign(
      'req-token-expired',
      jkt,
      Date.now() - 2 * 60 * 60 * 1000
    )
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).rejects.toMatchObject({ code: 'ExpiredToken' })
  })

  it('refuses a token for another PDS domain', async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-other', jkt)
    const token = sign('req-token-other', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: 'other.example' })
    ).rejects.toMatchObject({ code: 'InvalidToken' })
  })

  it('refuses a token whose session row is on another domain', async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-row-domain', jkt, {
      domain: 'other.test'
    })
    const token = sign('req-token-row-domain', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).rejects.toMatchObject({ code: 'InvalidToken' })
  })

  it("answers the session row's scope, not the token's claim", async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-row-scope', jkt, {
      scope: 'atproto transition:generic'
    })
    // The token claims `atproto` only; the live row grants more.
    const token = sign('req-token-row-scope', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).resolves.toMatchObject({ scope: 'atproto transition:generic' })
  })

  it('refuses a token whose session is gone', async () => {
    const { jkt } = await generateDpopKey()
    const token = sign('req-token-gone', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).rejects.toMatchObject({ code: 'InvalidToken' })
  })

  it('refuses a token bound to another DPoP key', async () => {
    const { jkt } = await generateDpopKey()
    await createSession('req-token-jkt', 'another-jkt')
    const token = sign('req-token-jkt', jkt)
    await expect(
      verifyOAuthAccessToken(database, token, { domain: TEST_DOMAIN })
    ).rejects.toMatchObject({ code: 'InvalidToken' })
  })

  it('returns null for a request without a DPoP token', async () => {
    const req = new Request(`${TEST_ISSUER}${PATH}`)
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).resolves.toBeNull()
  })

  it('verifies a resource request with a matching proof', async () => {
    const key = await generateDpopKey()
    await createSession('req-token-resource', key.jkt)
    const token = sign('req-token-resource', key.jkt)
    const proof = await makeDpopProof({
      key,
      method: 'GET',
      url: `${TEST_ISSUER}${PATH}`,
      nonce: currentDpopNonce(),
      accessToken: token
    })
    const req = new Request(`${TEST_ISSUER}${PATH}`, {
      headers: { authorization: `DPoP ${token}`, dpop: proof }
    })
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).resolves.toEqual({
      did,
      sessionId: 'req-token-resource',
      scope: 'atproto',
      clientId: CLIENT_ID,
      status: 'active'
    })
  })

  it('refuses a resource request when OAuth is off', async () => {
    setPdsOAuthEnv({ oauth: false })
    const key = await generateDpopKey()
    await createSession('req-token-off', key.jkt)
    const token = sign('req-token-off', key.jkt)
    const proof = await makeDpopProof({
      key,
      method: 'GET',
      url: `${TEST_ISSUER}${PATH}`,
      nonce: currentDpopNonce(),
      accessToken: token
    })
    const req = new Request(`${TEST_ISSUER}${PATH}`, {
      headers: { authorization: `DPoP ${token}`, dpop: proof }
    })
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).rejects.toMatchObject({ code: 'InvalidToken' })
  })

  it('does not spend a DPoP proof on a token whose session is gone', async () => {
    const key = await generateDpopKey()
    const token = sign('req-token-f9', key.jkt)
    const proof = await makeDpopProof({
      key,
      method: 'GET',
      url: `${TEST_ISSUER}${PATH}`,
      nonce: currentDpopNonce(),
      accessToken: token
    })
    const req = new Request(`${TEST_ISSUER}${PATH}`, {
      headers: { authorization: `DPoP ${token}`, dpop: proof }
    })
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).rejects.toMatchObject({ code: 'InvalidToken' })

    await createSession('req-token-f9', key.jkt)
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).resolves.toMatchObject({ sessionId: 'req-token-f9' })
  })

  it('refuses a resource proof whose ath does not match', async () => {
    const key = await generateDpopKey()
    await createSession('req-token-ath', key.jkt)
    const token = sign('req-token-ath', key.jkt)
    const proof = await makeDpopProof({
      key,
      method: 'GET',
      url: `${TEST_ISSUER}${PATH}`,
      nonce: currentDpopNonce(),
      accessToken: 'another-token'
    })
    const req = new Request(`${TEST_ISSUER}${PATH}`, {
      headers: { authorization: `DPoP ${token}`, dpop: proof }
    })
    await expect(
      verifyPdsOAuthResourceRequest({
        database,
        req,
        domain: TEST_DOMAIN,
        path: PATH
      })
    ).rejects.toMatchObject({ error: 'invalid_dpop_proof' })
  })
})
