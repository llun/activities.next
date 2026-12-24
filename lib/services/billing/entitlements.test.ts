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
      limits: PLAN_LIMITS.domain,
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
      limits: PLAN_LIMITS.shared,
      access: 'read_only'
    })
  })

  it('adds the extra storage that was bought to the plan', async () => {
    const { limits } = await getAccountEntitlements(
      databaseWith({ plan: 'shared', status: 'active', extraStorage: 3 }),
      'account',
      NOW
    )
    expect(limits).toEqual({
      ...PLAN_LIMITS.shared,
      storageBytes: PLAN_LIMITS.shared.storageBytes + 15 * 1024 ** 3
    })
  })
})
