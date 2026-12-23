import { getBillingAccess, getLapseDates } from './access'

const NOW = Date.UTC(2027, 0, 31)
const daysAgo = (days: number) => NOW - days * 24 * 60 * 60 * 1000

describe('getBillingAccess', () => {
  const stripe = { provider: 'stripe' as const }

  it('never restricts a plan an admin granted', () => {
    expect(
      getBillingAccess(
        { provider: 'manual', status: 'canceled', lapsedAt: daysAgo(100) },
        NOW
      )
    ).toBe('full')
  })

  it('is unpaid until the first payment', () => {
    expect(
      getBillingAccess({ ...stripe, status: 'pending', lapsedAt: null }, NOW)
    ).toBe('unpaid')
  })

  it('is full while payment has not stopped, also when a charge is retried', () => {
    expect(
      getBillingAccess({ ...stripe, status: 'active', lapsedAt: null }, NOW)
    ).toBe('full')
    expect(
      getBillingAccess({ ...stripe, status: 'past_due', lapsedAt: null }, NOW)
    ).toBe('full')
  })

  it('ignores an old lapse once the plan is active again', () => {
    expect(
      getBillingAccess(
        { ...stripe, status: 'active', lapsedAt: daysAgo(100) },
        NOW
      )
    ).toBe('full')
  })

  it('is never full once payment stopped, even without its time', () => {
    expect(
      getBillingAccess({ ...stripe, status: 'canceled', lapsedAt: null }, NOW)
    ).toBe('grace')
  })

  it.each([
    [0, 'grace'],
    [13.99, 'grace'],
    [14, 'read_only'],
    [44.99, 'read_only'],
    [45, 'frozen'],
    [89.99, 'frozen'],
    [90, 'expired']
  ])('%s days after payment stopped is %s', (days, access) => {
    expect(
      getBillingAccess(
        { ...stripe, status: 'canceled', lapsedAt: daysAgo(days) },
        NOW
      )
    ).toBe(access)
  })
})

describe('getLapseDates', () => {
  it('names the moments the restrictions of getBillingAccess start', () => {
    const lapsedAt = Date.UTC(2027, 0, 1)
    const { readOnlyAt, deleteAt } = getLapseDates(lapsedAt)
    const at = (now: number) =>
      getBillingAccess(
        { status: 'canceled', provider: 'stripe', lapsedAt },
        now
      )
    expect([at(readOnlyAt - 1), at(readOnlyAt)]).toEqual(['grace', 'read_only'])
    expect([at(deleteAt - 1), at(deleteAt)]).toEqual(['frozen', 'expired'])
  })
})
