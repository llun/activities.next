import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'

const CLIENT_ID = 'https://app.example/client-metadata.json'

describe('ending OAuth sessions with the account', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  const seed = async (name: string, domain = TEST_DOMAIN) => {
    const accountId = await database.createAccount({
      email: `${name}@${domain}`,
      username: name,
      passwordHash: TEST_PASSWORD_HASH,
      domain,
      privateKey: `priv-${name}`,
      publicKey: `pub-${name}`
    })
    const actor = (await database.getActorFromUsername({
      username: name,
      domain
    }))!
    const did = `did:plc:${name
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'o')
      .slice(0, 24)}`
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain,
      signingKey: `v1:key-${name}`,
      signingKeyDid: `did:key:zQ3sh${name}`,
      status: 'active'
    })
    const now = Date.now()
    await database.createPdsOAuthSession({
      id: `oauth-${name}`,
      did,
      domain,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      scope: 'atproto',
      dpopJkt: `jkt-${name}`,
      refreshTokenHash: `hash-${name}`,
      refreshExpiresAt: now + 60_000,
      expiresAt: now + 60_000
    })
    await database.createPdsOAuthRequest({
      id: `req-${name}`,
      domain,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      parameters: {},
      dpopJkt: `jkt-${name}`,
      expiresAt: now + 60_000
    })
    // A consented request names the DID, so a DID-scoped delete matches it.
    await db
      .updateTable('pds_oauth_requests')
      .set({ did })
      .where('id', '=', `req-${name}`)
      .execute()
    await database.upsertPdsOAuthAuthorizedClient({
      did,
      clientId: CLIENT_ID,
      scope: 'atproto'
    })
    return { accountId, actorId: actor.id, did, domain }
  }

  const oauthSessions = async (did: string) =>
    (
      await db
        .selectFrom('pds_oauth_sessions')
        .select('id')
        .where('did', '=', did)
        .execute()
    ).length
  const oauthRequests = async (name: string) =>
    (
      await db
        .selectFrom('pds_oauth_requests')
        .select('id')
        .where('id', '=', `req-${name}`)
        .execute()
    ).length
  const oauthAuthorizedClients = async (did: string) =>
    (
      await db
        .selectFrom('pds_oauth_authorized_clients')
        .select('clientId')
        .where('did', '=', did)
        .execute()
    ).length

  it('ends them when the domain ends app sign-in', async () => {
    const name = 'enddomain'
    const domain = 'end-domain.test'
    await database.createServedDomain({ domain, status: 'on' })
    const { did } = await seed(name, domain)
    await database.updateServedDomain({ domain, endPdsSessions: true })
    expect(await oauthSessions(did)).toBe(0)
    expect(await oauthRequests(name)).toBe(0)
    expect(await oauthAuthorizedClients(did)).toBe(0)
  })

  it('ends them when moderation suspends the account', async () => {
    const name = 'endmoderation'
    const { accountId, actorId, did } = await seed(name)
    await database.applyModerationAction({
      targetActorId: actorId,
      accountId,
      action: 'suspend',
      moderatorAccountId: 'moderator'
    })
    expect(await oauthSessions(did)).toBe(0)
    expect(await oauthRequests(name)).toBe(0)
    expect(await oauthAuthorizedClients(did)).toBe(0)
  })

  it('ends them when the repo status revokes sessions', async () => {
    const name = 'endstatus'
    const { did } = await seed(name)
    await database.updatePdsRepoStatus({
      did,
      status: 'deactivated',
      revokeCredentials: 'sessions'
    })
    expect(await oauthSessions(did)).toBe(0)
    expect(await oauthRequests(name)).toBe(0)
    expect(await oauthAuthorizedClients(did)).toBe(0)
  })

  it('ends them when the repo data is deleted', async () => {
    const name = 'enddelete'
    const { did } = await seed(name)
    await database.deletePdsRepoData({ did })
    expect(await oauthSessions(did)).toBe(0)
    expect(await oauthRequests(name)).toBe(0)
    expect(await oauthAuthorizedClients(did)).toBe(0)
  })

  it('keeps them when an app password is revoked', async () => {
    const { did } = await seed('endapppassword')
    await database.createPdsAppPassword({
      id: 'password-endapppassword',
      did,
      name: 'Phone',
      prefix: 'abcd',
      passwordHash: 'hash',
      privileged: false
    })
    await database.deletePdsAppPassword({ did, name: 'Phone' })
    expect(await oauthSessions(did)).toBe(1)
    expect(await oauthAuthorizedClients(did)).toBe(1)
  })
})
