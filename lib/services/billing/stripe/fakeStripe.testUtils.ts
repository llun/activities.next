import type { StripeParams } from './request'

type Subscription = {
  id: string
  status: string
  customer: string
  metadata: Record<string, string>
  price: string
  periodEnd: number
  endedAt: number | null
  invoice: string | null
  interval: string
  cancelAtPeriodEnd: boolean
}

type Invoice = {
  customer: string
  subscription: string
  status: string
  created: number
  amountPaid: number
  paymentIntent: string
}

type Call = {
  method: string
  path: string
  params: URLSearchParams
  headers: Record<string, string>
}

const seconds = (time: number) => Math.floor(time / 1000)

/**
 * The part of Stripe the billing code talks to, kept in memory. Put `fetch` in
 * the place of `safeRemoteFetch`.
 */
export const createFakeStripe = () => {
  const subscriptions = new Map<string, Subscription>()
  const invoices = new Map<string, Invoice>()
  const checkouts = new Map<string, StripeParams>()
  const refunds: string[] = []
  const unrefundable = new Set<string>()
  const calls: Call[] = []
  let sequence = 0
  let failure: {
    path: string
    status: number
    body?: object
    when: (call: Call) => boolean
  } | null = null
  let beforeAnswer: ((call: Call) => Promise<void> | void) | null = null

  const show = (subscription: Subscription) => ({
    id: subscription.id,
    object: 'subscription',
    status: subscription.status,
    customer: subscription.customer,
    cancel_at_period_end: subscription.cancelAtPeriodEnd,
    cancel_at: null,
    ended_at: subscription.endedAt && seconds(subscription.endedAt),
    latest_invoice: subscription.invoice,
    metadata: subscription.metadata,
    items: {
      data: [
        {
          current_period_end: seconds(subscription.periodEnd),
          price: {
            id: subscription.price,
            recurring: { interval: subscription.interval }
          }
        }
      ]
    }
  })
  const missing = { status: 404, body: { error: { code: 'resource_missing' } } }

  const answer = ({ method, path, params }: Call) => {
    const [resource, id, inner] = path.split('/')
    if (resource === 'subscriptions' && id === 'search') {
      const accountId = params.get('query')?.match(/:'(.*)'$/)?.[1]
      return {
        status: 200,
        body: {
          data: [...subscriptions.values()]
            .filter(({ metadata }) => metadata.accountId === accountId)
            .map(show)
        }
      }
    }
    if (resource === 'subscriptions') {
      const subscription = subscriptions.get(id)
      if (!subscription) return missing
      if (method === 'DELETE') {
        if (subscription.status === 'canceled') return missing
        subscription.status = 'canceled'
        subscription.endedAt = Date.now()
      }
      return { status: 200, body: show(subscription) }
    }
    if (resource === 'invoices' && id) {
      const invoice = invoices.get(id)
      if (!invoice) return missing
      return { status: 200, body: { created: seconds(invoice.created) } }
    }
    if (resource === 'invoices') {
      return {
        status: 200,
        body: {
          data: [...invoices.values()]
            .filter((invoice) =>
              (['customer', 'subscription', 'status'] as const).every(
                (name) =>
                  !params.has(name) || invoice[name] === params.get(name)
              )
            )
            .slice(0, Number(params.get('limit') ?? 10))
            .map(({ amountPaid }) => ({ amount_paid: amountPaid }))
        }
      }
    }
    if (resource === 'invoice_payments') {
      const invoice = invoices.get(params.get('invoice') ?? '')
      return {
        status: 200,
        body: {
          data:
            invoice?.status === (params.get('status') ?? 'paid')
              ? [
                  {
                    status: 'paid',
                    payment: { payment_intent: invoice.paymentIntent }
                  }
                ]
              : []
        }
      }
    }
    if (resource === 'refunds') {
      const intent = params.get('payment_intent')!
      if (unrefundable.has(intent)) {
        return { status: 400, body: { error: { code: 'charge_disputed' } } }
      }
      if (refunds.includes(intent)) {
        return {
          status: 400,
          body: { error: { code: 'charge_already_refunded' } }
        }
      }
      refunds.push(intent)
      return { status: 200, body: { id: 're_1' } }
    }
    if (resource === 'checkout' && inner) {
      const session = checkouts.get(inner)
      return session ? { status: 200, body: session } : missing
    }
    if (resource === 'checkout' || resource === 'billing_portal') {
      return {
        status: 200,
        body: { url: `https://pay.example/${resource}/${++sequence}` }
      }
    }
    return missing
  }

  const fetch = async ({
    url,
    method = 'GET',
    body,
    headers = {}
  }: {
    url: string
    method?: string
    body?: unknown
    headers?: Record<string, string>
  }) => {
    const { pathname, searchParams } = new URL(url)
    const call: Call = {
      method,
      path: decodeURIComponent(pathname.replace('/v1/', '')),
      params:
        typeof body === 'string' ? new URLSearchParams(body) : searchParams,
      headers
    }
    calls.push(call)
    await beforeAnswer?.(call)
    const result =
      failure && call.path.startsWith(failure.path) && failure.when(call)
        ? failure
        : answer(call)
    return { statusCode: result.status, body: JSON.stringify(result.body) }
  }

  return {
    fetch,
    calls,
    refunds,
    invoices,
    unrefundable,
    checkouts,
    /** A subscription that was paid once, unless `status` says otherwise. */
    subscribe: (
      metadata: Record<string, string>,
      {
        status = 'active',
        customer = `cus_${sequence + 1}`,
        price = 'price_sm',
        paidAt = Date.now(),
        isPaid = true,
        interval = 'month',
        periodEnd = Date.now() + 30 * 24 * 60 * 60 * 1000
      }: {
        status?: string
        customer?: string
        price?: string
        paidAt?: number | null
        /** False while the money of the invoice is still on its way. */
        isPaid?: boolean
        interval?: string
        periodEnd?: number
      } = {}
    ) => {
      const id = `sub_${++sequence}`
      const invoice = paidAt === null ? null : `in_${sequence}`
      if (invoice) {
        invoices.set(invoice, {
          customer,
          subscription: id,
          status: isPaid ? 'paid' : 'open',
          created: paidAt!,
          amountPaid: 100,
          paymentIntent: `pi_${sequence}`
        })
      }
      const subscription: Subscription = {
        id,
        status,
        customer,
        metadata,
        price,
        periodEnd,
        endedAt: null,
        invoice,
        interval,
        cancelAtPeriodEnd: false
      }
      subscriptions.set(id, subscription)
      return subscription
    },
    end: (subscription: Subscription) => {
      subscription.status = 'canceled'
      subscription.endedAt = Date.now()
    },
    forget: (id: string) => subscriptions.delete(id),
    failOn: (
      path: string,
      status: number,
      body: object = {},
      when: (call: Call) => boolean = () => true
    ) => {
      failure = { path, status, body, when }
    },
    onCall: (listener: typeof beforeAnswer) => {
      beforeAnswer = listener
    },
    reset: () => {
      subscriptions.clear()
      invoices.clear()
      checkouts.clear()
      refunds.length = 0
      unrefundable.clear()
      calls.length = 0
      failure = null
      beforeAnswer = null
    }
  }
}
