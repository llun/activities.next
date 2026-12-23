import {
  describePlanPrice,
  describeYearlySaving,
  formatPlanPrice
} from './planPrice'

const usd = (amount: number) => ({ amount, currency: 'USD' })

describe('plan prices in words', () => {
  it.each([
    [{ amount: 100, currency: 'USD' }, '$1'],
    [{ amount: 1250, currency: 'EUR' }, '€12.50'],
    // Stripe counts yen in yen, not in hundredths.
    [{ amount: 150, currency: 'JPY' }, '¥150']
  ])('writes %o as %s', (price, text) => {
    expect(formatPlanPrice(price)).toBe(text)
  })

  it('says how often, also while the price is not known', () => {
    expect(describePlanPrice(usd(1200), 'year')).toBe('$12 a year')
    expect(describePlanPrice(null, 'month')).toBe('Every month')
  })

  it('names what a year saves only when it saves something', () => {
    expect(describeYearlySaving({ month: usd(500), year: usd(5000) })).toBe(
      'Saves $10 a year.'
    )
    const nothingSaved = 'One charge a year instead of twelve.'
    expect(describeYearlySaving({ month: usd(100), year: usd(1200) })).toBe(
      nothingSaved
    )
    expect(
      describeYearlySaving({
        month: { amount: 500, currency: 'EUR' },
        year: usd(5000)
      })
    ).toBe(nothingSaved)
    expect(describeYearlySaving(null)).toBe(nothingSaved)
  })
})
