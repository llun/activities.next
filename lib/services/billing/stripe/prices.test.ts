import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import {
  clearPlanPrices,
  getMemberCharges,
  getPlanPrices,
  getStoragePrices
} from './prices'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))

const price = (interval: string, amount: number, more: object = {}) => ({
  id: `price_${interval}`,
  active: true,
  unit_amount: amount,
  currency: 'usd',
  recurring: { interval, interval_count: 1 },
  ...more
})

const stripeHas = (prices: Record<string, object>) =>
  vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
    const found = prices[new URL(String(url)).pathname.split('/prices/')[1]]
    return {
      statusCode: found ? 200 : 404,
      body: JSON.stringify(found ?? { error: { code: 'resource_missing' } })
    } as Awaited<ReturnType<typeof safeRemoteFetch>>
  })

describe('getPlanPrices', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearPlanPrices()
    vi.mocked(safeRemoteFetch).mockReset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_secret')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'pm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'py')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('reads both amounts from Stripe and keeps them for ten minutes', async () => {
    stripeHas({ pm: price('month', 300), py: price('year', 3600) })
    const expected = {
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    }
    await expect(getPlanPrices('shared')).resolves.toEqual(expected)
    await expect(getPlanPrices('shared')).resolves.toEqual(expected)
    expect(safeRemoteFetch).toHaveBeenCalledTimes(2)

    stripeHas({ pm: price('month', 600), py: price('year', 7200) })
    vi.advanceTimersByTime(10 * 60 * 1000)
    await expect(getPlanPrices('shared')).resolves.toMatchObject({
      month: { amount: 600 }
    })
  })

  it('asks nothing while a price or the key is not set', async () => {
    await expect(getPlanPrices('domain')).resolves.toBeNull()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', '')
    await expect(getPlanPrices('shared')).resolves.toBeNull()
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Stripe does not know a price', { pm: price('month', 300) }],
    [
      'the two prices are swapped',
      { pm: price('year', 3600), py: price('month', 300) }
    ],
    [
      'a price is archived',
      { pm: price('month', 300, { active: false }), py: price('year', 3600) }
    ],
    [
      'a price is charged every third month',
      {
        pm: price('month', 300, {
          recurring: { interval: 'month', interval_count: 3 }
        }),
        py: price('year', 3600)
      }
    ]
  ])(
    'has no prices to show when %s, and asks again soon',
    async (_, prices) => {
      stripeHas(prices)
      await expect(getPlanPrices('shared')).resolves.toBeNull()
      stripeHas({ pm: price('month', 300), py: price('year', 3600) })
      await expect(getPlanPrices('shared')).resolves.toBeNull()
      vi.advanceTimersByTime(60 * 1000)
      await expect(getPlanPrices('shared')).resolves.not.toBeNull()
    }
  )
})

describe('getStoragePrices', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('has none until both are set, and then reads them like a plan', async () => {
    clearPlanPrices()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_secret')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'gm')
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', '2000')
    await expect(getStoragePrices()).resolves.toBeNull()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR', 'gy')
    stripeHas({ gm: price('month', 300), gy: price('year', 3600) })
    await expect(getStoragePrices()).resolves.toMatchObject({
      month: { amount: 300 },
      year: { amount: 3600 }
    })
  })
})

describe('getMemberCharges', () => {
  const stripeAnswers = (statusCode: number, body: object) =>
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      statusCode,
      body: JSON.stringify(body)
    } as Awaited<ReturnType<typeof safeRemoteFetch>>)

  const item = (id: string, amount: number, quantity: number) => ({
    id: `si_${id}`,
    quantity,
    current_period_end: 1800000000,
    price: { id, unit_amount: amount, currency: 'usd' }
  })

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_secret')
  })
  afterEach(() => vi.unstubAllEnvs())

  it("reads the price of the member's own subscription, archived or not", async () => {
    stripeAnswers(200, {
      id: 'sub_1',
      items: { data: [item('price_year', 900, 1)] }
    })
    await expect(getMemberCharges('sub_1')).resolves.toEqual({
      plan: { amount: 900, currency: 'USD' },
      storageStep: null,
      pendingStorage: null
    })
    expect(String(vi.mocked(safeRemoteFetch).mock.calls[0][0].url)).toMatch(
      /\/subscriptions\/sub_1\?/
    )
  })

  it('reads what extra storage costs, and more of it that waits to be paid', async () => {
    const hosted = { hosted_invoice_url: 'https://pay.example/in_1' }
    const plan = item('price_plan', 300, 1)
    stripeAnswers(200, {
      id: 'sub_1',
      metadata: { storage_price: 'price_old' },
      latest_invoice: hosted,
      items: { data: [item('price_old', 80, 2), plan] }
    })
    const charges = {
      plan: { amount: 300, currency: 'USD' },
      storageStep: { amount: 80, currency: 'USD' },
      pendingStorage: null
    }
    await expect(getMemberCharges('sub_1')).resolves.toEqual(charges)

    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_new')
    // All items or only the changed one: Stripe does not say which.
    const more = item('price_new', 90, 3)
    for (const waiting of [[plan, more], [more]]) {
      stripeAnswers(200, {
        id: 'sub_1',
        latest_invoice: hosted,
        items: { data: [plan] },
        pending_update: { subscription_items: waiting }
      })
      await expect(getMemberCharges('sub_1')).resolves.toEqual({
        ...charges,
        storageStep: null,
        pendingStorage: { steps: 3, url: 'https://pay.example/in_1' }
      })
    }
  })

  it.each([
    [404, { error: { code: 'resource_missing' } }],
    [200, { id: 'sub_1', items: { data: [] } }]
  ])('knows no price when Stripe answers %i %o', async (status, body) => {
    stripeAnswers(status, body)
    await expect(getMemberCharges('sub_1')).resolves.toBeNull()
  })
})
