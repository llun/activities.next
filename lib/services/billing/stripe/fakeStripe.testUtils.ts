import { DAY_MS } from '@/lib/services/billing/access'

import type { StripeParams } from './request'

type Extra = { id: string; price: string; quantity: number }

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
  /** The second thing it can hold: extra storage. */
  extra: Extra | null
  /** A change that waits for its invoice to be paid. */
  pending: { extra: Extra | null; metadata: Record<string, string> } | null
}

type Invoice = {
  customer: string
  subscription: string
  status: string
  created: number
  amountPaid: number
  reason: string
  paymentIntent: string
}

type Call = {
  method: string
  path: string
  params: URLSearchParams
  headers: Record<string, string>
}

/** What every price of the fake costs. */
export const UNIT_AMOUNT = 100

const PERIOD_MS: Record<string, number> = {
  month: 30 * DAY_MS,
  year: 365 * DAY_MS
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
  // The next charge needs the member, as with a card that asks its bank.
  let isPaymentHeld = false
  // The next reads of a subscription answer with what it was before a change.
  let staleReads = 0
  let before: { id: string; body: object } | null = null
  const calls: Call[] = []
  let sequence = 0
  let failure: {
    path: string
    status: number
    body?: object
    when: (call: Call) => boolean
  } | null = null
  let beforeAnswer: ((call: Call) => Promise<void> | void) | null = null

  const showItems = (subscription: Subscription, extra: Extra | null) =>
    [
      {
        id: `si_plan_${subscription.id}`,
        price: subscription.price,
        quantity: 1
      },
      ...(extra ? [extra] : [])
    ].map(({ id, price, quantity }) => ({
      id,
      quantity,
      current_period_start: seconds(
        subscription.periodEnd - PERIOD_MS[subscription.interval]
      ),
      current_period_end: seconds(subscription.periodEnd),
      price: {
        id: price,
        unit_amount: UNIT_AMOUNT,
        currency: 'usd',
        recurring: { interval: subscription.interval }
      }
    }))

  const show = (subscription: Subscription, isExpanded = false) => ({
    id: subscription.id,
    object: 'subscription',
    status: subscription.status,
    customer: subscription.customer,
    cancel_at_period_end: subscription.cancelAtPeriodEnd,
    cancel_at: null,
    ended_at: subscription.endedAt && seconds(subscription.endedAt),
    latest_invoice:
      isExpanded && subscription.invoice
        ? {
            id: subscription.invoice,
            hosted_invoice_url: `https://pay.example/${subscription.invoice}`
          }
        : subscription.invoice,
    pending_update: subscription.pending && {
      subscription_items: showItems(subscription, subscription.pending.extra)
    },
    metadata: subscription.metadata,
    items: { data: showItems(subscription, subscription.extra) }
  })

  // One item more, with another number or gone.
  const getChange = (
    { extra }: Subscription,
    params: URLSearchParams,
    at: string
  ) => {
    const id = params.get(`${at}[0][id]`)
    if (id && id !== extra?.id) throw new Error(`No such item: ${id}`)
    if (params.get(`${at}[0][deleted]`) === 'true') return null
    const quantity = Number(params.get(`${at}[0][quantity]`) ?? 1)
    return extra && id
      ? { ...extra, quantity }
      : {
          id: `si_extra_${++sequence}`,
          price: params.get(`${at}[0][price]`)!,
          quantity
        }
  }
  // Half of the price, whatever the day: enough to tell charges apart.
  const prorate = (from: Extra | null, to: Extra | null) =>
    (((to?.quantity ?? 0) - (from?.quantity ?? 0)) * UNIT_AMOUNT) / 2

  const change = (subscription: Subscription, params: URLSearchParams) => {
    const metadata = { ...subscription.metadata }
    for (const [name, value] of params) {
      const key = name.match(/^metadata\[(.*)\]$/)?.[1]
      if (key) metadata[key] = value
    }
    const extra = getChange(subscription, params, 'items')
    const isCharged = params.get('proration_behavior') === 'always_invoice'
    if (isCharged) {
      const id = `in_${++sequence}`
      invoices.set(id, {
        customer: subscription.customer,
        subscription: subscription.id,
        status: isPaymentHeld ? 'open' : 'paid',
        created: Date.now(),
        amountPaid: prorate(subscription.extra, extra),
        reason: 'subscription_update',
        paymentIntent: `pi_${sequence}`
      })
      subscription.invoice = id
      if (isPaymentHeld) {
        subscription.pending = { extra, metadata }
        return
      }
    }
    Object.assign(subscription, { extra, metadata, pending: null })
  }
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
            .map((subscription) => show(subscription))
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
      const isExpanded = params.get('expand[0]') === 'latest_invoice'
      if (method === 'POST') {
        // Stripe takes no other change while one waits for its payment.
        if (subscription.pending) return { status: 400, body: { error: {} } }
        before = { id, body: show(subscription, isExpanded) }
        change(subscription, params)
      }
      if (method === 'GET' && staleReads > 0 && before?.id === id) {
        staleReads -= 1
        return { status: 200, body: before.body }
      }
      return { status: 200, body: show(subscription, isExpanded) }
    }
    if (path === 'invoices/create_preview') {
      const subscription = subscriptions.get(params.get('subscription')!)
      if (!subscription) return missing
      const at = 'subscription_details[items]'
      const amount = prorate(
        subscription.extra,
        getChange(subscription, params, at)
      )
      return { status: 200, body: { amount_due: amount, currency: 'usd' } }
    }
    if (resource === 'invoices') {
      return {
        status: 200,
        body: {
          data: [...invoices]
            .filter(
              ([, invoice]) =>
                (['customer', 'subscription', 'status'] as const).every(
                  (name) =>
                    !params.has(name) || invoice[name] === params.get(name)
                ) &&
                seconds(invoice.created) >= Number(params.get('created[gte]'))
            )
            .slice(0, Number(params.get('limit') ?? 10))
            .map(([invoiceId, { amountPaid, reason }]) => ({
              id: invoiceId,
              amount_paid: amountPaid,
              billing_reason: reason
            }))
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
          amountPaid: UNIT_AMOUNT,
          reason: 'subscription_create',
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
        cancelAtPeriodEnd: false,
        extra: null,
        pending: null
      }
      subscriptions.set(id, subscription)
      return subscription
    },
    /** From now on a charge waits until `payHeld`. */
    holdPayments: () => {
      isPaymentHeld = true
    },
    /** After the next change, this many reads do not show it yet. */
    readLate: (times: number) => {
      staleReads = times
    },
    payHeld: (subscription: Subscription) => {
      const invoice = invoices.get(subscription.invoice!)!
      invoice.status = 'paid'
      Object.assign(subscription, { ...subscription.pending, pending: null })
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
      isPaymentHeld = false
      staleReads = 0
      before = null
    }
  }
}
