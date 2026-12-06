import crypto from 'node:crypto'

import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  TEST_DOMAIN as STUB_DOMAIN,
  TEST_PASSWORD_HASH
} from '@/lib/stub/const'

import { signOAuthAccessToken } from './accessToken'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  generateDpopKey,
  setPdsOAuthEnv
} from './fixtures/testSupport'
import { handlePdsOAuthRevoke } from './revoke'

const LOOPBACK_CLIENT =
  'http://localhost?redirect_uri=http://127.0.0.1/callback&scope=atproto'
const OTHER_CLIENT = 'https://other.example/client-metadata.json'
const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

describe('handlePdsOAuthRevoke', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS
  const originalKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  let did: string
  let jkt: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    setPdsOAuthEnv()
    await database.createAccount({
      email: `revoke@${STUB_DOMAIN}`,
      username: 'revoke',
      passwordHash: TEST_PASSWORD_HASH,
      domain: STUB_DOMAIN,
      privateKey: 'priv-revoke',
      publicKey: 'pub-revoke'
    })
    const actor = await database.getActorFromUsername({
      username: 'revoke',
      domain: STUB_DOMAIN
    })
    if (!actor) throw new Error('Missing actor')
    did = 'did:plc:revoke'
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key-revoke',
      signingKeyDid: 'did:key:zQ3shrevoke',
      status: 'active'
    })
  })

  beforeEach(async () => {
    setPdsOAuthEnv()
    jkt = (await generateDpopKey()).jkt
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

  const createSession = async ({
    id,
    clientId = LOOPBACK_CLIENT,
    domain = TEST_DOMAIN
  }: {
    id: string
    clientId?: string
    domain?: string
  }) => {
    const refreshToken = `${id}.${crypto.randomBytes(16).toString('base64url')}`
    const now = Date.now()
    await database.createPdsOAuthSession({
      id,
      did,
      domain,
      clientId,
      clientAuth: { method: 'none' },
      scope: 'atproto',
      dpopJkt: jkt,
      refreshTokenHash: hash(refreshToken),
      refreshExpiresAt: now + 60_000,
      expiresAt: now + 60_000
    })
    const accessToken = signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer: TEST_ISSUER,
      audience: `did:web:pds.${TEST_DOMAIN}`,
      did,
      scope: 'atproto',
      clientId,
      sessionId: id,
      jkt
    })
    return { refreshToken, accessToken }
  }

  const revoke = (token: string, clientId = LOOPBACK_CLIENT) =>
    handlePdsOAuthRevoke({
      database,
      domain: TEST_DOMAIN,
      issuer: TEST_ISSUER,
      params: new URLSearchParams({ client_id: clientId, token })
    })

  it('ends the session an access token names', async () => {
    const { accessToken } = await createSession({ id: 'req-revoke-access' })
    await revoke(accessToken)
    await expect(
      database.getPdsOAuthSession({ id: 'req-revoke-access' })
    ).resolves.toBeNull()
  })

  it('ends the session a refresh token names', async () => {
    const { refreshToken } = await createSession({ id: 'req-revoke-refresh' })
    await revoke(refreshToken)
    await expect(
      database.getPdsOAuthSession({ id: 'req-revoke-refresh' })
    ).resolves.toBeNull()
  })

  it('ignores an unknown token', async () => {
    await expect(revoke('not-a-token')).resolves.toBeUndefined()
  })

  it('does not end another client’s session', async () => {
    const { accessToken } = await createSession({
      id: 'req-revoke-other',
      clientId: OTHER_CLIENT
    })
    await revoke(accessToken)
    await expect(
      database.getPdsOAuthSession({ id: 'req-revoke-other' })
    ).resolves.not.toBeNull()
  })

  it.each(['access', 'refresh'] as const)(
    'does not end a session on another domain named by its %s token',
    async (kind) => {
      const id = `req-revoke-domain-${kind}`
      const tokens = await createSession({ id, domain: 'other.test' })
      await revoke(kind === 'access' ? tokens.accessToken : tokens.refreshToken)
      await expect(database.getPdsOAuthSession({ id })).resolves.not.toBeNull()
    }
  )
})
