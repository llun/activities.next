import type { Database } from '@/lib/database/types'
import type { PlanPrice } from '@/lib/services/billing/plans'
import type { CheckoutChoice } from '@/lib/services/billing/priceTerms'
import type { Actor } from '@/lib/types/domain/actor'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { createCheckout } from './checkout'
import * as terms from './priceTerms'
import { clearPlanPrices, getMemberCharges, getPlanPrices } from './prices'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
vi.mock('./priceTerms', () => ({
  PRICE_EXPAND: ['product'],
  SUBSCRIPTION_EXPAND: ['customer'],
  withPriceTerms: vi.fn(),
  getPaidPrice: vi.fn(),
  getCheckoutParams: vi.fn()
}))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test'
}))
vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  ensureServedDomainsFresh: vi.fn()
}))
vi.mock('@/lib/services/domains/localDomains', () => ({
  getServedLinkDomain: () => null
}))

const stripeAnswers = (getBody: (url: URL) => object) =>
  vi.mocked(safeRemoteFetch).mockImplementation(
    async ({ url }) =>
      ({
        statusCode: 200,
        body: JSON.stringify(getBody(new URL(String(url))))
      }) as Awaited<ReturnType<typeof safeRemoteFetch>>
  )
const getExpanded = () =>
  vi
    .mocked(safeRemoteFetch)
    .mock.calls.map(([{ url }]) =>
      [...new URL(String(url)).searchParams].map(([, value]) => value)
    )

// What a server with its own version of `./priceTerms` can count on.
describe("the server's own price terms", () => {
  beforeEach(() => {
    clearPlanPrices()
    vi.mocked(safeRemoteFetch).mockReset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_secret')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'month')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'year')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('get all Stripe says about a price that is sold, and may refuse it', async () => {
    stripeAnswers((url) => {
      const interval = url.pathname.split('/').at(-1)
      return {
        active: true,
        unit_amount: 300,
        currency: 'usd',
        recurring: { interval, interval_count: 1 },
        product: { name: `Per ${interval}` }
      }
    })
    const double = (price: PlanPrice) => ({ ...price, amount: 600 })
    vi.mocked(terms.withPriceTerms).mockImplementation(double)
    await expect(getPlanPrices('shared')).resolves.toMatchObject({
      month: { amount: 600 },
      year: { amount: 600 }
    })
    expect(terms.withPriceTerms).toHaveBeenCalledWith(
      { amount: 300, currency: 'USD' },
      expect.objectContaining({ product: { name: 'Per year' } })
    )
    expect(getExpanded()).toEqual([['product'], ['product']])

    clearPlanPrices()
    vi.mocked(terms.withPriceTerms).mockImplementation(() => {
      throw new Error('Not like this')
    })
    await expect(getPlanPrices('shared')).resolves.toBeNull()
  })

  it('say what a member pays, from the whole subscription', async () => {
    const price = { id: 'p1', unit_amount: 300, currency: 'usd', nickname: 'P' }
    const latestInvoice = { total: 363 }
    stripeAnswers(() => ({
      id: 'sub_1',
      currency: 'eur',
      latest_invoice: latestInvoice,
      items: {
        data: [
          {
            id: 'si_1',
            quantity: 1,
            current_period_end: 1800000000,
            price,
            tax_rates: [21]
          }
        ]
      }
    }))
    const paid = { amount: 363, currency: 'EUR' }
    vi.mocked(terms.getPaidPrice).mockReturnValue(paid)
    await expect(getMemberCharges('sub_1')).resolves.toMatchObject({
      plan: paid
    })
    expect(terms.getPaidPrice).toHaveBeenCalledWith(
      { amount: 300, currency: 'USD' },
      {
        price: expect.objectContaining({ nickname: 'P' }),
        subscription: expect.objectContaining({
          currency: 'eur',
          latest_invoice: latestInvoice,
          items: {
            data: [expect.objectContaining({ tax_rates: [21] })]
          }
        })
      }
    )
    expect(getExpanded()).toEqual([['latest_invoice', 'customer']])
  })

  it('add to the checkout, but never change what is paid for', async () => {
    stripeAnswers(() => ({ url: 'https://pay.example/1' }))
    vi.mocked(terms.getCheckoutParams).mockReturnValue({
      locale: 'nl',
      mode: 'payment',
      subscription_data: { trial_period_days: 7, metadata: {} }
    })
    const database = {
      getBillingSubscription: async () => ({ plan: 'shared' }),
      getActorsForAccount: async () => [{}]
    } as unknown as Database
    const actor = {
      domain: 'llun.test',
      account: { id: 'a1', email: 'mira@mail.example' }
    } as Actor
    const choice = {} as CheckoutChoice
    await createCheckout(database, actor, 'year', choice)
    expect(vi.mocked(terms.getCheckoutParams).mock.calls[0][0]).toBe(choice)
    const [{ body }] = vi.mocked(safeRemoteFetch).mock.calls[0]
    expect(Object.fromEntries(new URLSearchParams(String(body)))).toMatchObject(
      {
        locale: 'nl',
        mode: 'subscription',
        'line_items[0][price]': 'year',
        'subscription_data[trial_period_days]': '7',
        'subscription_data[metadata][accountId]': 'a1'
      }
    )
  })
})
