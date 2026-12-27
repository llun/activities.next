import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { DAY_MS } from '@/lib/services/billing/access'
import { getQuotaLimit } from '@/lib/services/medias/quota'

import { changeExtraStorage, quoteExtraStorage } from './extraStorage'
import { createFakeStripe } from './fakeStripe.testUtils'
import { syncStripeSubscription } from './syncSubscription'

const GIGABYTE = 1024 ** 3
const PERIOD_MS = 30 * DAY_MS

const stripe = vi.hoisted(() => ({
  current: null as ReturnType<typeof createFakeStripe> | null
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => stripe.current!.fetch(options)
}))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test'
}))

describe('extra storage', () => {
  const { database, prepare, destroy } = createTestDatabase()
  const fake = createFakeStripe()
  let sequence = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    stripe.current = fake
  })
  beforeEach(() => {
    fake.reset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'price_sy')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_gm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR', 'price_gy')
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', `${5 * GIGABYTE}`)
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', `${5 * GIGABYTE}`)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  afterAll(async () => {
    await destroy()
  })

  const join = async (interval: 'month' | 'year' = 'month') => {
    const username = `keeper${++sequence}`
    const accountId = await database.createAccount({
      email: `${username}@mail.example`,
      username,
      domain: 'llun.test',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    const subscription = fake.subscribe(
      { server: 'llun.test', accountId, plan: 'shared' },
      { interval, price: interval === 'month' ? 'price_sm' : 'price_sy' }
    )
    await syncStripeSubscription(database, subscription.id)
    fake.calls.length = 0
    return { accountId, subscription }
  }
  const getRow = (accountId: string) =>
    database.getBillingSubscription({ accountId })
  const getStorage = async (accountId: string) =>
    (await getQuotaLimit(database, accountId)) / GIGABYTE
  const getCharges = () =>
    [...fake.invoices.values()]
      .filter(({ reason }) => reason === 'subscription_update')
      .map(({ amountPaid }) => amountPaid)

  // As the page does it: look the price up, then pay it.
  const buy = async (accountId: string, steps: number, from: number) => {
    const quote = await quoteExtraStorage(database, accountId, steps)
    if ('refused' in quote) throw new Error(quote.refused)
    const change = await changeExtraStorage(database, accountId, {
      steps,
      from,
      quotedAt: quote.quotedAt
    })
    return { due: quote.due?.amount, ...change }
  }
  const renew = async (
    subscription: Awaited<ReturnType<typeof join>>['subscription']
  ) => {
    subscription.periodEnd += PERIOD_MS
    await syncStripeSubscription(database, subscription.id)
  }

  it('charges what was shown and gives the storage at once', async () => {
    const { accountId } = await join()
    await expect(getStorage(accountId)).resolves.toBe(5)
    await expect(buy(accountId, 2, 0)).resolves.toEqual({
      due: 100,
      payUrl: null
    })
    expect(getCharges()).toEqual([100])
    await expect(getStorage(accountId)).resolves.toBe(15)

    const { params, headers } = fake.calls.find(
      ({ method, path }) =>
        method === 'POST' && path.startsWith('subscriptions/')
    )!
    expect(Object.fromEntries(params)).toMatchObject({
      'items[0][price]': 'price_gm',
      'items[0][quantity]': '2',
      'metadata[storage_price]': 'price_gm',
      proration_behavior: 'always_invoice',
      payment_behavior: 'pending_if_incomplete',
      proration_date: expect.stringMatching(/^\d{10}$/)
    })
    // The amount that is charged is worked out for the moment it was shown.
    const preview = fake.calls.find(
      ({ path }) => path === 'invoices/create_preview'
    )!
    expect(params.get('proration_date')).toBe(
      preview.params.get('subscription_details[proration_date]')
    )
    expect(JSON.stringify(headers)).toContain('storage-sub_')
    // Buying storage is not another month of the plan.
    await expect(getRow(accountId)).resolves.toMatchObject({
      plan: 'shared',
      billingInterval: 'month',
      paidPeriods: 1,
      extraStorage: 2,
      nextExtraStorage: 2
    })
  })

  it('sells it by the year to who pays by the year', async () => {
    const { accountId, subscription } = await join('year')
    await buy(accountId, 1, 0)
    expect(subscription.extra).toMatchObject({ price: 'price_gy' })
  })

  it('charges only what is new', async () => {
    const { accountId } = await join()
    await buy(accountId, 1, 0)
    await expect(buy(accountId, 3, 1)).resolves.toMatchObject({ due: 100 })
    expect(getCharges()).toEqual([50, 100])
    await expect(getStorage(accountId)).resolves.toBe(20)
  })

  it('takes less from the next period on, without a charge', async () => {
    const { accountId, subscription } = await join()
    await buy(accountId, 3, 0)
    await expect(buy(accountId, 1, 3)).resolves.toEqual({
      due: undefined,
      payUrl: null
    })
    await expect(getRow(accountId)).resolves.toMatchObject({
      extraStorage: 3,
      nextExtraStorage: 1
    })
    await expect(getStorage(accountId)).resolves.toBe(20)
    await renew(subscription)
    await expect(getStorage(accountId)).resolves.toBe(10)
    await buy(accountId, 0, 1)
    await expect(getStorage(accountId)).resolves.toBe(10)
    await renew(subscription)
    await expect(getStorage(accountId)).resolves.toBe(5)
    expect(getCharges()).toEqual([150])
  })

  it('charges nothing for having back what is paid for already', async () => {
    const { accountId } = await join()
    await buy(accountId, 3, 0)
    await buy(accountId, 0, 3)
    await expect(buy(accountId, 2, 3)).resolves.toMatchObject({ payUrl: null })
    await expect(getRow(accountId)).resolves.toMatchObject({
      extraStorage: 3,
      nextExtraStorage: 2
    })
    // While less is planned there is no more: a payment that fails would leave
    // the member with a bill they had called off.
    await expect(quoteExtraStorage(database, accountId, 4)).resolves.toEqual({
      refused: 'outdated'
    })
    await expect(
      changeExtraStorage(database, accountId, {
        steps: 4,
        from: 3,
        quotedAt: Math.floor(Date.now() / 1000)
      })
    ).resolves.toEqual({ refused: 'outdated' })
    await buy(accountId, 3, 3)
    await expect(buy(accountId, 4, 3)).resolves.toMatchObject({ due: 50 })
    await expect(getRow(accountId)).resolves.toMatchObject({
      extraStorage: 4,
      nextExtraStorage: 4
    })
    expect(getCharges()).toEqual([150, 50])
  })

  it('waits until Stripe shows what was paid for', async () => {
    const { accountId } = await join()
    const quote = await quoteExtraStorage(database, accountId, 1)
    fake.onCall(({ method, path }) => {
      if (method === 'POST' && path.startsWith('subscriptions/')) {
        fake.readLate(1)
      }
    })
    await changeExtraStorage(database, accountId, {
      steps: 1,
      from: 0,
      quotedAt: (quote as { quotedAt: number }).quotedAt
    })
    await expect(getStorage(accountId)).resolves.toBe(10)
  })

  it('gives nothing until a payment that needs the member went through', async () => {
    const { accountId, subscription } = await join()
    fake.holdPayments()
    await expect(buy(accountId, 1, 0)).resolves.toMatchObject({
      payUrl: expect.stringContaining('https://pay.example/in_')
    })
    await expect(getStorage(accountId)).resolves.toBe(5)
    // One at a time: a second invoice could be paid as well.
    const waiting = { refused: 'waiting' }
    await expect(quoteExtraStorage(database, accountId, 2)).resolves.toEqual(
      waiting
    )
    await expect(
      changeExtraStorage(database, accountId, {
        steps: 2,
        from: 0,
        quotedAt: Math.floor(Date.now() / 1000)
      })
    ).resolves.toEqual(waiting)
    expect(getCharges()).toHaveLength(1)
    fake.payHeld(subscription)
    await syncStripeSubscription(database, subscription.id)
    await expect(getStorage(accountId)).resolves.toBe(10)
    await expect(getRow(accountId)).resolves.toMatchObject({ paidPeriods: 1 })
  })

  it('keeps the price it was bought at once another one is set', async () => {
    const { accountId, subscription } = await join()
    await buy(accountId, 1, 0)
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm2')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_gm2')
    await buy(accountId, 2, 1)
    expect(subscription.extra).toMatchObject({ price: 'price_gm', quantity: 2 })
    await expect(getRow(accountId)).resolves.toMatchObject({
      plan: 'shared',
      extraStorage: 2
    })
  })

  it('refuses a change to something else than the member saw', async () => {
    const { accountId } = await join()
    await buy(accountId, 1, 0)
    const now = Math.floor(Date.now() / 1000)
    for (const change of [
      { steps: 2, from: 0, quotedAt: now },
      { steps: 2, from: 1, quotedAt: now - 16 * 60 },
      { steps: 2, from: 1, quotedAt: now + 5 * 60 },
      { steps: 2, from: 1 },
      { steps: 21, from: 1, quotedAt: now }
    ]) {
      await expect(
        changeExtraStorage(database, accountId, change)
      ).resolves.toEqual({ refused: 'outdated' })
    }
    expect(getCharges()).toEqual([50])
  })

  it('refuses a price that was shown before the period that now runs', async () => {
    const { accountId, subscription } = await join()
    const quotedAt = Math.floor(Date.now() / 1000) - 60
    // Renewed ten seconds ago.
    subscription.periodEnd = Date.now() + PERIOD_MS - 10_000
    await expect(
      changeExtraStorage(database, accountId, { steps: 1, from: 0, quotedAt })
    ).resolves.toEqual({ refused: 'outdated' })
  })

  it('sells it only while it has a price, but lets everybody stop', async () => {
    const { accountId } = await join()
    await buy(accountId, 1, 0)
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', '')
    const other = await join()
    await expect(
      quoteExtraStorage(database, other.accountId, 1)
    ).resolves.toEqual({ refused: 'not-sold' })
    // Not even to who has some of it at a price of before.
    await expect(quoteExtraStorage(database, accountId, 2)).resolves.toEqual({
      refused: 'not-sold'
    })
    await expect(
      changeExtraStorage(database, accountId, { steps: 0, from: 1 })
    ).resolves.toEqual({ payUrl: null })
    await expect(getRow(accountId)).resolves.toMatchObject({
      extraStorage: 1,
      nextExtraStorage: 0
    })
  })

  it('refuses who is not paying for a plan', async () => {
    const { accountId, subscription } = await join()
    const refused = { refused: 'not-paid' }
    const attempts = () =>
      Promise.all([
        quoteExtraStorage(database, accountId, 1),
        changeExtraStorage(database, accountId, { steps: 1, from: 0 })
      ])
    subscription.cancelAtPeriodEnd = true
    await syncStripeSubscription(database, subscription.id)
    await expect(attempts()).resolves.toEqual([refused, refused])
    fake.end(subscription)
    await syncStripeSubscription(database, subscription.id)
    await expect(attempts()).resolves.toEqual([refused, refused])
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'manual'
    })
    await expect(attempts()).resolves.toEqual([refused, refused])
  })

  it('pays the plan and the storage back when both are ended early', async () => {
    const { accountId, subscription } = await join()
    await buy(accountId, 1, 0)
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'manual'
    })
    await syncStripeSubscription(database, subscription.id)
    expect(subscription.status).toBe('canceled')
    expect(fake.refunds).toHaveLength(2)
  })
})
