import type { BillingSubscription } from '@/lib/database/domains/billing/types'

import { getAccountEntitlements } from './entitlements'
import { PLAN_LIMITS } from './plans'

const NOW = Date.UTC(2027, 0, 31)

const databaseWith = (subscription: Partial<BillingSubscription> | null) => ({
  getBillingSubscription: vi.fn(
    async () =>
      subscription &&
      ({ extraStorage: 0, ...subscription } as BillingSubscription)
  )
})

describe('getAccountEntitlements', () => {
  beforeEach(() => {
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', '3000')
    vi.stubEnv('ACTIVITIES_BILLING_DOMAIN_STORAGE_BYTES', '7000')
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', '2000')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('leaves an account without a plan on the server limits', async () => {
    await expect(
      getAccountEntitlements(databaseWith(null), 'account', NOW)
    ).resolves.toEqual({ plan: null, limits: null, access: 'full' })
  })

  it('gives a paid account the limits of its plan', async () => {
    await expect(
      getAccountEntitlements(
        databaseWith({ plan: 'domain', status: 'active', lapsedAt: null }),
        'account',
        NOW
      )
    ).resolves.toEqual({
      plan: 'domain',
      limits: {
        ...PLAN_LIMITS.domain,
        storageBytes: 7000,
        extraStorageBytes: 0
      },
      access: 'full'
    })
  })

  it('works out the restriction from when payment stopped', async () => {
    await expect(
      getAccountEntitlements(
        databaseWith({
          plan: 'shared',
          status: 'canceled',
          lapsedAt: NOW - 20 * 24 * 60 * 60 * 1000
        }),
        'account',
        NOW
      )
    ).resolves.toEqual({
      plan: 'shared',
      limits: {
        ...PLAN_LIMITS.shared,
        storageBytes: 3000,
        extraStorageBytes: 0
      },
      access: 'read_only'
    })
  })

  it('adds the extra storage that was bought to the plan', async () => {
    const { limits } = await getAccountEntitlements(
      databaseWith({ plan: 'shared', status: 'active', extraStorage: 3 }),
      'account',
      NOW
    )
    expect(limits).toMatchObject({
      storageBytes: 3000,
      extraStorageBytes: 6000
    })
  })

  it('has no size of its own for a plan or a step', async () => {
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', '')
    vi.stubEnv('ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES', '')
    const { limits } = await getAccountEntitlements(
      databaseWith({ plan: 'shared', status: 'active', extraStorage: 3 }),
      'account',
      NOW
    )
    expect(limits).toMatchObject({ storageBytes: null, extraStorageBytes: 0 })
  })
})
