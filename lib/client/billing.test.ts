import {
  changeExtraStorage,
  createBillingCheckout,
  createBillingPortal,
  quoteExtraStorage,
  refreshBilling
} from './billing'

const answer = (body: object, status = 200) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status }))

const sent = (fetchSpy: ReturnType<typeof answer>) => {
  const [url, init] = fetchSpy.mock.lastCall!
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
      body: { interval: 'year', choice: {} }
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

  it('asks what more storage costs, and buys it at that price', async () => {
    const due = { amount: 450, currency: 'USD' }
    const quoting = answer({ due, quoted_at: 1_800_000_000 })
    await expect(quoteExtraStorage(2)).resolves.toEqual({
      due,
      quotedAt: 1_800_000_000
    })
    expect(sent(quoting)).toMatchObject({
      url: '/api/v1/billing/storage/quote',
      body: { steps: 2 }
    })
    const buying = answer({ url: 'https://pay.example/in_1' })
    await expect(
      changeExtraStorage({ steps: 2, from: 1, quotedAt: 1_800_000_000 })
    ).resolves.toBe('https://pay.example/in_1')
    expect(sent(buying)).toEqual({
      url: '/api/v1/billing/storage',
      method: 'POST',
      body: { steps: 2, from: 1, quoted_at: 1_800_000_000 }
    })
  })

  it("throws the server's own words", async () => {
    answer({ error: 'Your plan is already paid' }, 422)
    await expect(createBillingCheckout('month')).rejects.toThrow(
      'Your plan is already paid'
    )
  })
})
