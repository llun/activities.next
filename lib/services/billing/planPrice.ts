import type { BillingInterval, PlanPrice, PlanPrices } from './plans'

// Client components print prices too, so nothing here may need the server.

/** "$12", "€1.50", "¥150". */
export const formatPlanPrice = ({ amount, currency }: PlanPrice): string => {
  const format = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger'
  })
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2
  return format.format(amount / 10 ** digits)
}

/** "$12 a year", or "Every year" while the price is not known. */
export const describePlanPrice = (
  price: PlanPrice | null | undefined,
  interval: BillingInterval
): string =>
  price ? `${formatPlanPrice(price)} a ${interval}` : `Every ${interval}`

/** What paying once a year gives, for the line under that choice. */
export const describeYearlySaving = (prices: PlanPrices | null): string => {
  if (prices && prices.month.currency === prices.year.currency) {
    const { currency } = prices.year
    const amount = prices.month.amount * 12 - prices.year.amount
    if (amount > 0) {
      return `Saves ${formatPlanPrice({ amount, currency })} a year.`
    }
  }
  return 'One charge a year instead of twelve.'
}
