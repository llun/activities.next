import bcrypt from 'bcrypt'

import {
  type TestDatabase,
  createTestDatabase
} from '@/lib/database/testing/createTestDatabase'

const HOST = 'test.example.com'
const BASE_URL = `https://${HOST}`
const EMAIL = 'unpaid@example.com'
const PASSWORD = 'testpassword123'
const REDIRECT = 'https://client.example/callback'

const holder = vi.hoisted(() => ({ testDb: null as TestDatabase | null }))

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: HOST,
    serviceName: 'Activities.next Test',
    secretPhase: 'test-secret-phrase-that-is-long-enough-1234567890',
    trustedHosts: [],
    auth: { enableCredential: true }
  }),
  getBaseURL: () => BASE_URL
}))
vi.mock('@/lib/database', () => ({
  getKysely: () => holder.testDb?.db,
  getDatabase: () => holder.testDb?.database ?? null
}))

// The real better-auth instance: its own endpoints take a session without
// going through the app's guards.
describe('better-auth endpoints for an account that has not paid', () => {
  let accountId: string
  let cookie = ''

  const call = async (method: 'GET' | 'POST', path: string, body?: object) => {
    const { getAuth } = await import('@/lib/services/auth/auth')
    return getAuth(BASE_URL).handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          origin: BASE_URL,
          cookie
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      })
    )
  }

  const authorizePath = `/oauth2/authorize?${new URLSearchParams({
    client_id: 'client-1',
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: 'read',
    state: 'state-1',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256'
  })}`

  const endpoints: [string, () => Promise<Response>][] = [
    [
      'turn on two-factor sign-in',
      () => call('POST', '/two-factor/enable', { password: PASSWORD })
    ],
    ['change its name', () => call('POST', '/update-user', { name: 'Paid' })],
    ['add a passkey', () => call('GET', '/passkey/generate-register-options')],
    ['list its sessions', () => call('GET', '/list-sessions')],
    ['sign in to another site', () => call('GET', authorizePath)]
  ]

  beforeAll(async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    holder.testDb = testDb
    accountId = await testDb.database.createAccount({
      domain: HOST,
      email: EMAIL,
      username: 'unpaid',
      passwordHash: await bcrypt.hash(PASSWORD, 4),
      publicKey: 'public',
      privateKey: 'private',
      plan: 'shared'
    })
    await testDb.db
      .insertInto('oauthClient')
      .values({
        id: 'client-row-1',
        clientId: 'client-1',
        clientSecret: 'hashed',
        name: 'A site',
        redirectUris: JSON.stringify([REDIRECT]),
        scopes: JSON.stringify(['read']),
        grantTypes: JSON.stringify(['authorization_code']),
        type: 'web'
      })
      .execute()
    const signIn = await call('POST', '/sign-in/email', {
      email: EMAIL,
      password: PASSWORD
    })
    expect(signIn.status).toBe(200)
    cookie = (signIn.headers.get('set-cookie') ?? '')
      .split(/,(?=\s*[\w.-]+=)/)
      .map((entry) => entry.split(';')[0].trim())
      .join('; ')
  })

  afterAll(async () => {
    await holder.testDb?.destroy()
  })

  it.each(endpoints)('does not let it %s', async (_, request) => {
    const response = await request()
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      message: 'This account is not active yet'
    })
  })

  it('has no way to register an app here, approved or not', async () => {
    const response = await call('POST', '/oauth2/create-client', {
      redirect_uris: [REDIRECT]
    })
    expect(response.status).toBe(404)
  })

  it('lets it read its session', async () => {
    const response = await call('GET', '/get-session')
    await expect(response.json()).resolves.toMatchObject({
      user: { id: accountId }
    })
  })

  it('lets all of it through once the account is approved', async () => {
    await holder.testDb!.database.approveAccount({ accountId })
    for (const [, request] of endpoints.slice(1)) {
      expect((await request()).status).toBeLessThan(400)
    }
  })

  it('lets it sign out', async () => {
    await holder
      .testDb!.db.updateTable('accounts')
      .set({ approvedAt: null })
      .where('id', '=', accountId)
      .execute()
    expect((await call('POST', '/sign-out', {})).status).toBe(200)
  })
})
