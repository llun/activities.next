import {
  createBillingCheckout,
  createBillingPortal,
  refreshBilling
} from './billing'

const answer = (body: object, status = 200) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status }))

const sent = (fetchSpy: ReturnType<typeof answer>) => {
  const [url, init] = fetchSpy.mock.calls[0]
  return { url, method: init?.method, body: JSON.parse(String(init?.body)) }
}

describe('billing client', () => {
  afterEach(() => vi.restoreAllMocks())

  it('asks for a page to pay the chosen interval on', async () => {
    const fetchSpy = answer({ url: 'https://checkout.stripe.com/c/1' })
    await expect(createBillingCheckout('year')).resolves.toBe(
      'https://checkout.stripe.com/c/1'
    )
    expect(sent(fetchSpy)).toEqual({
      url: '/api/v1/billing/checkout',
      method: 'POST',
      body: { interval: 'year' }
    })
  })

  it("asks for the member's own page at Stripe", async () => {
    const fetchSpy = answer({ url: 'https://billing.stripe.com/p/1' })
    await expect(createBillingPortal()).resolves.toBe(
      'https://billing.stripe.com/p/1'
    )
    expect(sent(fetchSpy)).toMatchObject({
      url: '/api/v1/billing/portal',
      body: {}
    })
  })

  it('has a payment looked up by its id', async () => {
    const fetchSpy = answer({ access: 'full' })
    await expect(refreshBilling('cs_1')).resolves.toBe('full')
    expect(sent(fetchSpy)).toMatchObject({
      url: '/api/v1/billing/refresh',
      body: { checkout_id: 'cs_1' }
    })
  })

  it("throws the server's own words", async () => {
    answer({ error: 'Your plan is already paid' }, 422)
    await expect(createBillingCheckout('month')).rejects.toThrow(
      'Your plan is already paid'
    )
  })
})
