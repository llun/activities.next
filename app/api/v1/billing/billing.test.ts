import { NextRequest } from 'next/server'
import { z } from 'zod'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { resetRouteRateLimitsForTests } from '@/lib/services/auth/routeRateLimits'
import { createFakeStripe } from '@/lib/services/billing/stripe/fakeStripe.testUtils'
import { getCheckoutParams } from '@/lib/services/billing/stripe/priceTerms'

import { POST as checkout } from './checkout/route'
import { POST as portal } from './portal/route'
import { POST as refresh } from './refresh/route'
import { POST as quote } from './storage/quote/route'
import { POST as storage } from './storage/route'

const mocks = vi.hoisted(() => ({
  stripe: null as ReturnType<typeof createFakeStripe> | null,
  database: null as Database | null,
  email: null as string | null
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => mocks.stripe!.fetch(options)
}))
// A server with price terms of its own, which are told a country.
vi.mock('@/lib/services/billing/stripe/priceTerms', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  CheckoutChoiceRequest: z.object({ country: z.string() }),
  getCheckoutParams: vi.fn(() => ({}))
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => mocks.database }))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: async () =>
    mocks.email ? { user: { email: mocks.email } } : null
}))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test',
  buildBaseURL: (domain: string) => `https://${domain}`
}))

describe('billing routes', () => {
  const { database, prepare, destroy } = createTestDatabase()
  const fake = createFakeStripe()
  let accountId: string
  let sequence = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mocks.stripe = fake
    mocks.database = database
  })
  beforeEach(async () => {
    fake.reset()
    await resetRouteRateLimitsForTests()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
    const username = `member${++sequence}`
    mocks.email = `${username}@mail.example`
    accountId = await database.createAccount({
      email: mocks.email,
      username,
      domain: 'llun.test',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  afterAll(async () => {
    await destroy()
  })

  const lapse = (daysAgo: number, providerCustomerId?: string) =>
    database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe',
      paidPeriods: 1,
      providerCustomerId,
      lapsedAt: Date.now() - daysAgo * 24 * 60 * 60 * 1000
    })

  const call = async (
    route: typeof checkout,
    body: object = {},
    origin = 'https://llun.test'
  ) => {
    const response = await route(
      new NextRequest('https://llun.test/api/v1/billing/any', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({}) }
    )
    return {
      status: response.status,
      body: await response.json().catch(() => null),
      cache: response.headers.get('cache-control')
    }
  }

  it('sends a frozen member to pay', async () => {
    await lapse(50)
    await expect(call(checkout, { interval: 'month' })).resolves.toEqual({
      status: 200,
      body: { url: expect.stringContaining('https://pay.example/checkout') },
      cache: 'no-store'
    })
  })

  it("hands what was chosen to the server's own price terms", async () => {
    await lapse(1)
    const choice = { country: 'NL' }
    await expect(
      call(checkout, { interval: 'month', choice })
    ).resolves.toMatchObject({ status: 200 })
    expect(getCheckoutParams).toHaveBeenLastCalledWith(choice)
    await expect(
      call(checkout, { interval: 'month', choice: {} })
    ).resolves.toMatchObject({ status: 422 })
  })

  it('says why there is nothing to pay', async () => {
    const pay = async (interval: string) =>
      (await call(checkout, { interval })).status
    await expect(pay('week')).resolves.toBe(422)
    await expect(pay('month')).resolves.toBe(404)
    await lapse(1)
    await expect(pay('year')).resolves.toBe(503)
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe'
    })
    await expect(pay('month')).resolves.toBe(409)
    expect(fake.calls).toHaveLength(0)
  })

  it('opens the portal of a member who paid before', async () => {
    await expect(call(portal)).resolves.toMatchObject({ status: 404 })
    await lapse(1, `cus_portal`)
    await expect(call(portal)).resolves.toMatchObject({
      status: 200,
      body: { url: expect.stringContaining('billing_portal') }
    })
  })

  it('answers with the plan as Stripe has it now', async () => {
    await lapse(20)
    await expect(call(refresh)).resolves.toMatchObject({
      status: 200,
      body: { plan: 'shared', access: 'read_only' }
    })
    const { id } = fake.subscribe({ server: 'llun.test', accountId })
    fake.checkouts.set('cs_test_a1', {
      client_reference_id: accountId,
      subscription: id
    })
    await expect(
      call(refresh, { checkout_id: 'cs_test_a1' })
    ).resolves.toMatchObject({
      status: 200,
      body: { plan: 'shared', access: 'full' }
    })
    await expect(
      call(refresh, { checkout_id: '../customers/cus_1' })
    ).resolves.toMatchObject({ status: 422 })
  })

  it('lets a suspended member stop paying, but not start', async () => {
    await lapse(1, `cus_suspended`)
    const [actor] = await database.getActorsForAccount({ accountId })
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    await expect(call(checkout, { interval: 'month' })).resolves.toMatchObject({
      status: 403
    })
    await expect(call(portal)).resolves.toMatchObject({ status: 200 })
  })

  it('sells extra storage at the price that was shown', async () => {
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_gm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR', 'price_gy')
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', '2000')
    await expect(call(quote, { steps: 1 })).resolves.toMatchObject({
      status: 409
    })
    const { id } = fake.subscribe({ server: 'llun.test', accountId })
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: id,
      billingInterval: 'month'
    })
    const { status, body } = await call(quote, { steps: 2 })
    expect({ status, body }).toEqual({
      status: 200,
      body: {
        due: { amount: 100, currency: 'USD' },
        quoted_at: expect.any(Number)
      }
    })
    const buy = { steps: 2, from: 0, quoted_at: body.quoted_at }
    await expect(call(storage, { steps: 2, from: 0 })).resolves.toMatchObject({
      status: 409
    })
    await expect(call(storage, buy)).resolves.toEqual({
      status: 200,
      body: { url: null },
      cache: 'no-store'
    })
    await expect(call(storage, buy)).resolves.toMatchObject({ status: 409 })
    fake.holdPayments()
    const more = await call(quote, { steps: 3 })
    await expect(
      call(storage, { steps: 3, from: 2, quoted_at: more.body.quoted_at })
    ).resolves.toMatchObject({
      status: 200,
      body: { url: expect.stringContaining('https://pay.example/in_') }
    })
    await expect(call(quote, { steps: 4 })).resolves.toMatchObject({
      status: 409,
      body: { error: expect.stringContaining('still open') }
    })
    for (const steps of [-1, 1.5, 21, '1', null]) {
      await expect(call(quote, { steps })).resolves.toMatchObject({
        status: 422
      })
      await expect(call(storage, { steps, from: 2 })).resolves.toMatchObject({
        status: 422
      })
    }
  })

  it('lets a suspended member have less storage, but not more', async () => {
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_gm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR', 'price_gy')
    const subscription = fake.subscribe(
      { server: 'llun.test', accountId },
      { customer: 'cus_less' }
    )
    subscription.extra = { id: 'si_1', price: 'price_gm', quantity: 1 }
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: subscription.id
    })
    const [actor] = await database.getActorsForAccount({ accountId })
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    const quoted_at = Math.floor(Date.now() / 1000)
    await expect(
      call(storage, { steps: 2, from: 1, quoted_at })
    ).resolves.toMatchObject({ status: 403 })
    await expect(call(storage, { steps: 0, from: 1 })).resolves.toMatchObject({
      status: 200
    })
    expect(subscription.extra).toBeNull()
  })

  it('counts looking up prices apart from paying', async () => {
    const { id } = fake.subscribe({ server: 'llun.test', accountId })
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: id
    })
    for (let index = 0; index < 60; index += 1) {
      expect((await call(quote, { steps: 0 })).status).toBe(200)
    }
    expect((await call(quote, { steps: 0 })).status).toBe(429)
    expect((await call(refresh)).status).toBe(200)
  })

  it('does not pass on what went wrong at Stripe', async () => {
    await lapse(1)
    fake.failOn('checkout', 400, { error: { code: 'x', message: 'secret' } })
    const answer = await call(checkout, { interval: 'month' })
    expect(answer.status).toBe(502)
    expect(JSON.stringify(answer.body)).not.toMatch(/secret|"x"/)
  })

  it('refuses strangers, other sites and too many calls', async () => {
    await lapse(1)
    const pay = async (origin?: string) =>
      (await call(checkout, { interval: 'month' }, origin)).status
    await expect(pay('https://evil.example')).resolves.toBe(403)
    const statuses = []
    for (let index = 0; index < 21; index += 1) statuses.push(await pay())
    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true)
    expect(statuses[20]).toBe(429)
    mocks.email = null
    const answer = await call(checkout, { interval: 'month' })
    expect(answer.status).not.toBe(200)
    expect(answer.body?.url).toBeUndefined()
  })

  it('is not there on a server that sells nothing', async () => {
    await lapse(1, 'cus_none')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', '')
    for (const route of [checkout, portal, refresh, quote, storage]) {
      await expect(call(route, { interval: 'month' })).resolves.toMatchObject({
        status: 404
      })
    }
  })
})
