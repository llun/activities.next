import { z } from 'zod'

import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { StripeError, encodeStripeParams, requestStripe } from './request'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))

const answer = (statusCode: number, body: unknown) =>
  vi.mocked(safeRemoteFetch).mockResolvedValueOnce({
    statusCode,
    body: typeof body === 'string' ? body : JSON.stringify(body)
  } as Awaited<ReturnType<typeof safeRemoteFetch>>)

describe('encodeStripeParams', () => {
  it('writes lists and objects the way Stripe reads them', () => {
    expect(
      decodeURIComponent(
        encodeStripeParams({
          mode: 'subscription',
          line_items: [{ price: 'price_1', quantity: 1 }],
          subscription_data: { metadata: { accountId: 'a&b' } },
          managed_payments: { enabled: true },
          left_out: undefined,
          empty: null
        })
      )
    ).toBe(
      'mode=subscription&line_items[0][price]=price_1&line_items[0][quantity]=1' +
        '&subscription_data[metadata][accountId]=a&b&managed_payments[enabled]=true'
    )
  })
})

describe('requestStripe', () => {
  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_secret')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const Thing = z.object({ id: z.string() })

  it('posts a form with the key, a pinned version and the idempotency key', async () => {
    answer(200, { id: 're_1', more: 'dropped' })
    await expect(
      requestStripe('POST', 'refunds', Thing, { payment_intent: 'pi_1' }, 'k1')
    ).resolves.toEqual({ id: 're_1' })
    expect(safeRemoteFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.stripe.com/v1/refunds',
        method: 'POST',
        body: 'payment_intent=pi_1',
        allowCrossHostRedirects: false,
        headers: {
          Authorization: 'Bearer sk_test_secret',
          'Stripe-Version': expect.stringMatching(/^\d{4}-\d{2}-\d{2}\.\w+$/),
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': 'k1'
        }
      })
    )
  })

  it('puts what a GET asks for in the address', async () => {
    answer(200, { id: 'in_1' })
    await requestStripe('GET', 'invoices', Thing, { customer: 'cus_1' })
    const [{ url, body }] = vi.mocked(safeRemoteFetch).mock.calls[0]
    expect(url).toBe('https://api.stripe.com/v1/invoices?customer=cus_1')
    expect(body).toBeUndefined()
  })

  it('names the status and code of a refusal, and nothing Stripe quotes', async () => {
    answer(400, {
      error: { code: 'email_invalid', message: 'Invalid: ana@mail.example' }
    })
    const error = await requestStripe('POST', 'checkout/sessions', Thing).catch(
      (thrown: unknown) => thrown
    )
    expect(error).toBeInstanceOf(StripeError)
    expect(error).toMatchObject({ status: 400, code: 'email_invalid' })
    expect(String(error)).not.toContain('ana@mail.example')
  })

  it.each([
    ['a page instead of JSON', () => answer(200, '<html>')],
    ['a reply that misses what is needed', () => answer(200, {})],
    ['an outage', () => answer(503, '')],
    [
      'no connection',
      () =>
        vi.mocked(safeRemoteFetch).mockRejectedValueOnce(new Error('reset'))
    ]
  ])('throws a StripeError for %s', async (_, prepare) => {
    prepare()
    await expect(requestStripe('GET', 'invoices', Thing)).rejects.toThrow(
      StripeError
    )
  })

  it('sends nothing without a key', async () => {
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', '')
    await expect(requestStripe('GET', 'invoices', Thing)).rejects.toThrow(
      StripeError
    )
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })
})
