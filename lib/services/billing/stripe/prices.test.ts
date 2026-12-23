import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { clearPlanPrices, getPlanPrices } from './prices'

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
    const found = prices[String(url).split('/prices/')[1]]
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
    stripeHas({ pm: price('month', 100), py: price('year', 1200) })
    const expected = {
      month: { amount: 100, currency: 'USD' },
      year: { amount: 1200, currency: 'USD' }
    }
    await expect(getPlanPrices('shared')).resolves.toEqual(expected)
    await expect(getPlanPrices('shared')).resolves.toEqual(expected)
    expect(safeRemoteFetch).toHaveBeenCalledTimes(2)

    stripeHas({ pm: price('month', 200), py: price('year', 2400) })
    vi.advanceTimersByTime(10 * 60 * 1000)
    await expect(getPlanPrices('shared')).resolves.toMatchObject({
      month: { amount: 200 }
    })
  })

  it('asks nothing while a price or the key is not set', async () => {
    await expect(getPlanPrices('domain')).resolves.toBeNull()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', '')
    await expect(getPlanPrices('shared')).resolves.toBeNull()
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Stripe does not know a price', { pm: price('month', 100) }],
    [
      'the two prices are swapped',
      { pm: price('year', 1200), py: price('month', 100) }
    ],
    [
      'a price is archived',
      { pm: price('month', 100, { active: false }), py: price('year', 1200) }
    ],
    [
      'a price is charged every third month',
      {
        pm: price('month', 100, {
          recurring: { interval: 'month', interval_count: 3 }
        }),
        py: price('year', 1200)
      }
    ]
  ])(
    'has no prices to show when %s, and asks again soon',
    async (_, prices) => {
      stripeHas(prices)
      await expect(getPlanPrices('shared')).resolves.toBeNull()
      stripeHas({ pm: price('month', 100), py: price('year', 1200) })
      await expect(getPlanPrices('shared')).resolves.toBeNull()
      vi.advanceTimersByTime(60 * 1000)
      await expect(getPlanPrices('shared')).resolves.not.toBeNull()
    }
  )
})
