import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { billingRoute } from '@/lib/services/billing/billingRoute'
import { Scope } from '@/lib/types/database/operations'
import { getLocalActorId } from '@/lib/utils/activitypubId'
import {
  getActorFromSession,
  getPayingActorFromSession
} from '@/lib/utils/getActorFromSession'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

import { AdminApiGuard } from './AdminApiGuard'
import { AuthenticatedGuard } from './AuthenticatedGuard'
import { OAuthAppGuard, OAuthGuard, OptionalOAuthGuard } from './OAuthGuard'
import {
  type StoredTokenSeed,
  hashToken,
  stubAccessTokenLookup
} from './OAuthGuard.testUtils'
import { resolveSessionAccount, resolveSessionActor } from './sessionActor'

const EMAIL = 'unpaid@mail.example'
const TOKEN = 'unpaid-token'

const mocks = vi.hoisted(() => ({ database: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => mocks.database }))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: async () => ({ user: { email: EMAIL } })
}))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test'
}))

describe('an account that has not paid for its plan', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  const tokens = new Map<string, StoredTokenSeed>()
  const actorId = getLocalActorId({ domain: 'llun.test', username: 'unpaid' })
  let accountId: string

  const handler = vi.fn(async (_req: unknown, context: object) => {
    const actor = (context as { currentActor?: { id: string } | null })
      .currentActor
    return Response.json({ actor: actor?.id ?? null })
  })
  const params = { params: Promise.resolve({}) }
  const request = (headers: Record<string, string> = {}, method = 'GET') =>
    new NextRequest('https://llun.test/api/test', {
      method,
      headers: { Origin: 'https://llun.test', ...headers }
    })
  const bearer = { Authorization: `Bearer ${TOKEN}` }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mocks.database = database
    stubAccessTokenLookup(database, (hashed) => tokens.get(hashed))
    accountId = await database.createAccount({
      email: EMAIL,
      username: 'unpaid',
      domain: 'llun.test',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public',
      plan: 'shared'
    })
    tokens.set(hashToken(TOKEN), {
      referenceId: actorId,
      expiresAt: Date.now() + 3600_000,
      scopes: JSON.stringify(['read', 'write', 'admin:read'])
    })
  })
  beforeEach(() => {
    handler.mockClear()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  afterAll(() => destroy())

  it('is refused with its token', async () => {
    const guard = OAuthGuard([Scope.enum.read], handler)
    expect((await guard(request(bearer), params)).status).toBe(403)
    const app = OAuthAppGuard([Scope.enum.read], handler)
    expect((await app(request(bearer), params)).status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
  })

  it('reads public things as nobody', async () => {
    const guard = OptionalOAuthGuard([Scope.enum.read], handler)
    for (const headers of [bearer, {}]) {
      const response = await guard(request(headers), params)
      await expect(response.json()).resolves.toEqual({ actor: null })
    }
  })

  it('reaches the one endpoint that resends its confirmation email', async () => {
    const guard = OAuthGuard([Scope.enum.write], handler, {
      unconfirmedAccount: 'allow'
    })
    const response = await guard(request(bearer, 'POST'), params)
    // The write is still refused where nothing allows it for an unpaid plan.
    expect(response.status).toBe(403)
    const resend = await guard(
      new NextRequest('https://llun.test/api/v1/emails/confirmations', {
        method: 'POST',
        headers: bearer
      }),
      params
    )
    await expect(resend.json()).resolves.toEqual({ actor: actorId })
  })

  it('is signed out everywhere but where it pays', async () => {
    const session = { user: { email: EMAIL } }
    await expect(getActorFromSession(database, session)).resolves.toBeNull()
    await expect(
      getPayingActorFromSession(database, session)
    ).resolves.toMatchObject({ id: actorId })
    await expect(resolveSessionActor(database)).resolves.toEqual({
      type: 'unauthenticated'
    })
    await expect(resolveSessionAccount(database)).resolves.toEqual({
      type: 'unauthenticated'
    })

    const cookieOnly = OAuthGuard([Scope.enum.read], handler)
    expect((await cookieOnly(request(), params)).status).toBe(401)
    for (const options of [
      {},
      { allowUnconfirmedAccount: true, allowModerationBlocked: true }
    ]) {
      const guard = AuthenticatedGuard(handler, options)
      const response = await guard(request({}, 'POST'), params)
      expect(response.headers.get('location')).toBe(
        'https://llun.test/auth/signin'
      )
    }
    expect(handler).not.toHaveBeenCalled()

    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    const pay = billingRoute(async (_req, context) => ({
      data: { accountId: context.accountId }
    }))
    const response = await pay(
      new NextRequest('https://llun.test/api/v1/billing/checkout', {
        method: 'POST',
        headers: { Origin: 'https://llun.test' }
      }),
      params
    )
    await expect(response.json()).resolves.toEqual({ accountId })
  })

  it('is no admin, whatever its role', async () => {
    await db
      .updateTable('accounts')
      .set({ role: 'admin' })
      .where('id', '=', accountId)
      .execute()
    await expect(
      getAdminFromSession(database, { user: { email: EMAIL } })
    ).resolves.toBeNull()
    const guard = AdminApiGuard([], handler as never)
    expect((await guard(request(), params)).status).toBe(403)
    expect((await guard(request(bearer), params)).status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
  })

  it('may act like anyone once it is approved', async () => {
    await database.approveAccount({ accountId })
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe'
    })
    const guard = OAuthGuard([Scope.enum.read], handler)
    const response = await guard(request(bearer), params)
    await expect(response.json()).resolves.toEqual({ actor: actorId })
    await expect(
      getActorFromSession(database, { user: { email: EMAIL } })
    ).resolves.toMatchObject({ id: actorId })
  })
})
