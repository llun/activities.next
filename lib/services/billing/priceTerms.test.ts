import { addPrices, describePriceList, getCheckoutChoice } from './priceTerms'
import { CheckoutChoiceRequest } from './stripe/priceTerms'

const price = (amount: number, currency = 'USD') => ({ amount, currency })

describe('price terms', () => {
  it('adds up what is paid together', () => {
    expect(addPrices(price(300), 4)).toEqual(price(1200))
    expect(addPrices(price(700), 1, price(300), 2)).toEqual(price(1300))
    expect(addPrices(price(700), 1, price(300), 0)).toEqual(price(700))
  })

  it('names no total of two currencies', () => {
    expect(addPrices(price(700), 1, price(300, 'EUR'), 2)).toBeNull()
  })

  it('takes at the checkout what the pages send along', () => {
    const choice = getCheckoutChoice()
    expect(CheckoutChoiceRequest.parse(choice)).toEqual(choice)
  })

  it('lists the prices of a plan for an admin', () => {
    expect(describePriceList({ month: price(300), year: price(3600) })).toBe(
      '$3 a month, $36 a year'
    )
  })
})
