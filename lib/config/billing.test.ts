import { getBillingConfig, isExtraStorageSold } from './billing'

describe('getBillingConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('has nothing set by default', () => {
    expect(getBillingConfig()).toEqual({
      secretKey: null,
      webhookSecret: null,
      managedPayments: true,
      prices: {
        shared: { month: null, year: null },
        domain: { month: null, year: null }
      },
      storagePrices: { month: null, year: null },
      storageBytes: { shared: null, domain: null },
      extraStorageStepBytes: null
    })
  })

  it('reads every value, counting a blank one as missing', () => {
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', ' sk_test_1 ')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET', '  ')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'price_sy')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_DOMAIN_MONTH', 'price_dm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_DOMAIN_YEAR', 'price_dy')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', 'price_gm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR', 'price_gy')
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', '3000')
    vi.stubEnv('ACTIVITIES_BILLING_DOMAIN_STORAGE_BYTES', ' 7000 ')
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', '2000')

    expect(getBillingConfig()).toEqual({
      secretKey: 'sk_test_1',
      webhookSecret: null,
      managedPayments: true,
      prices: {
        shared: { month: 'price_sm', year: 'price_sy' },
        domain: { month: 'price_dm', year: 'price_dy' }
      },
      storagePrices: { month: 'price_gm', year: 'price_gy' },
      storageBytes: { shared: 3000, domain: 7000 },
      extraStorageStepBytes: 2000
    })
  })

  it.each(['', '0', '-5', '5GB', '1.5', '1e9', '99999999999999999'])(
    'takes %j as no size',
    (value) => {
      vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', value)
      expect(getBillingConfig().storageBytes.shared).toBeNull()
    }
  )

  it('sells extra storage once both prices and the size are set', () => {
    const variables = [
      'ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH',
      'ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR',
      'ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES'
    ]
    for (const variable of variables) {
      expect(isExtraStorageSold()).toBe(false)
      vi.stubEnv(variable, '2000')
    }
    expect(isExtraStorageSold()).toBe(true)
  })

  it.each([
    [undefined, true],
    ['', true],
    ['true', true],
    ['false', false],
    [' FALSE ', false],
    ['nonsense', true]
  ])('takes managed payments %j as %s', (value, expected) => {
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_MANAGED_PAYMENTS', value)
    expect(getBillingConfig().managedPayments).toBe(expected)
  })
})
