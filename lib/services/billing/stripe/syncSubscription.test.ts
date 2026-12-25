import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Actor } from '@/lib/types/domain/actor'

import { createCheckout, createPortalUrl } from './checkout'
import { createFakeStripe } from './fakeStripe.testUtils'
import {
  endStripeSubscription,
  recoverStripeSubscription,
  refreshStripeSubscription,
  syncStripeSubscription
} from './syncSubscription'

const DAY_MS = 24 * 60 * 60 * 1000

const stripe = vi.hoisted(() => ({
  current: null as ReturnType<typeof createFakeStripe> | null
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => stripe.current!.fetch(options)
}))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test', trustedHosts: ['pay.example'] }),
  getBaseURL: () => 'https://llun.test',
  buildBaseURL: (domain: string) => `https://${domain}`
}))

describe('Stripe subscriptions', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  const fake = createFakeStripe()
  let sequence = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    stripe.current = fake
  })
  beforeEach(() => {
    fake.reset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR', 'price_sy')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_DOMAIN_MONTH', 'price_dm')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  afterAll(async () => {
    await destroy()
  })

  const signUp = async (plan: 'shared' | 'domain' = 'shared') => {
    const username = `payer${++sequence}`
    const accountId = await database.createAccount({
      email: `${username}@mail.example`,
      username,
      domain: 'pay.example',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    await database.saveBillingSubscription({
      accountId,
      plan,
      status: 'pending',
      provider: 'stripe'
    })
    return accountId
  }
  const getActor = async (accountId: string) => {
    const [actor] = await database.getActorsForAccount({ accountId })
    return {
      ...actor,
      account: await database.getAccountFromId({ id: accountId })
    } as Actor
  }
  const getRow = (accountId: string) =>
    database.getBillingSubscription({ accountId })
  const soldTo = (accountId: string) => ({
    server: 'llun.test',
    accountId,
    plan: 'shared'
  })

  describe('createCheckout', () => {
    it('sends a new member to Stripe with what the plan needs later', async () => {
      const accountId = await signUp()
      const actor = await getActor(accountId)
      await expect(createCheckout(database, actor, 'year')).resolves.toEqual({
        url: expect.stringContaining('https://pay.example/')
      })
      const { method, path, params } = fake.calls[0]
      expect([method, path]).toEqual(['POST', 'checkout/sessions'])
      const sent = Object.fromEntries(params)
      expect(sent).toMatchObject({
        mode: 'subscription',
        'line_items[0][price]': 'price_sy',
        client_reference_id: accountId,
        customer_email: actor.account!.email,
        'metadata[server]': 'llun.test',
        'subscription_data[metadata][server]': 'llun.test',
        'subscription_data[metadata][accountId]': accountId,
        'managed_payments[enabled]': 'true',
        success_url:
          'https://pay.example/account/billing?checkout={CHECKOUT_SESSION_ID}'
      })
      expect(sent).not.toHaveProperty('customer')
      // Nothing is given before it is paid.
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'pending'
      })
    })

    it('keeps the customer of a member who comes back', async () => {
      const accountId = await signUp()
      const first = fake.subscribe(soldTo(accountId), { customer: 'cus_back' })
      await syncStripeSubscription(database, first.id)
      fake.end(first)
      await syncStripeSubscription(database, first.id)
      fake.calls.length = 0
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_MANAGED_PAYMENTS', 'false')
      await createCheckout(database, await getActor(accountId), 'month')
      const sent = Object.fromEntries(fake.calls[0].params)
      expect(sent.customer).toBe('cus_back')
      expect(sent).not.toHaveProperty('customer_email')
      expect(sent).not.toHaveProperty('managed_payments[enabled]')
    })

    it('starts over with the email when Stripe no longer has the customer', async () => {
      const accountId = await signUp()
      const first = fake.subscribe(soldTo(accountId), { customer: 'cus_gone' })
      await syncStripeSubscription(database, first.id)
      fake.end(first)
      await syncStripeSubscription(database, first.id)
      fake.calls.length = 0
      fake.failOn(
        'checkout',
        400,
        { error: { code: 'resource_missing' } },
        ({ params }) => params.has('customer')
      )
      const actor = await getActor(accountId)
      await expect(
        createCheckout(database, actor, 'month')
      ).resolves.toHaveProperty('url')
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[1].params.get('customer_email')).toBe(
        actor.account!.email
      )
      fake.failOn('checkout', 400, { error: { code: 'parameter_invalid' } })
      await expect(createCheckout(database, actor, 'month')).rejects.toThrow()
    })

    it('refuses who has nothing to pay', async () => {
      const paid = await signUp()
      await syncStripeSubscription(database, fake.subscribe(soldTo(paid)).id)
      const noPrice = await signUp('domain')
      const deleting = await signUp()
      const actor = await getActor(deleting)
      await database.scheduleActorDeletion({
        actorId: actor.id,
        scheduledAt: null
      })
      await database.startActorDeletion({ actorId: actor.id })
      const noPlan = await getActor(paid)
      noPlan.account!.id = 'unknown'
      fake.calls.length = 0
      await expect(
        Promise.all([
          createCheckout(database, await getActor(paid), 'month'),
          createCheckout(database, await getActor(noPrice), 'year'),
          createCheckout(database, actor, 'month'),
          createCheckout(database, noPlan, 'month')
        ])
      ).resolves.toEqual([
        { refused: 'paid' },
        { refused: 'not-set-up' },
        { refused: 'deleting' },
        { refused: 'no-plan' }
      ])
      expect(fake.calls).toHaveLength(0)
    })
  })

  it('opens the portal only for a member Stripe knows', async () => {
    const accountId = await signUp()
    const actor = await getActor(accountId)
    await expect(createPortalUrl(database, actor)).resolves.toBeNull()
    const { id } = fake.subscribe(soldTo(accountId), { customer: 'cus_p' })
    await syncStripeSubscription(database, id)
    await expect(createPortalUrl(database, actor)).resolves.toContain('portal')
    expect(Object.fromEntries(fake.calls.at(-1)!.params)).toEqual({
      customer: 'cus_p',
      return_url: 'https://pay.example/account/billing'
    })
  })

  describe('syncStripeSubscription', () => {
    it('gives the plan once it is paid, and approves the account', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await expect(
        syncStripeSubscription(database, subscription.id)
      ).resolves.toBe(accountId)
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        plan: 'shared',
        billingInterval: 'month',
        status: 'active',
        providerCustomerId: subscription.customer,
        providerSubscriptionId: subscription.id,
        currentPeriodEnd: Math.floor(subscription.periodEnd / 1000) * 1000,
        paidPeriods: 1
      })
      const account = await database.getAccountFromId({ id: accountId })
      expect(account?.approvedAt).toBeTruthy()
    })

    it('takes the plan from the price, else from what was written at checkout', async () => {
      const [changed, replaced] = [await signUp(), await signUp()]
      await syncStripeSubscription(
        database,
        fake.subscribe(soldTo(changed), { price: 'price_dm' }).id
      )
      await syncStripeSubscription(
        database,
        fake.subscribe(soldTo(replaced), { price: 'price_old' }).id
      )
      await expect(getRow(changed)).resolves.toMatchObject({ plan: 'domain' })
      await expect(getRow(replaced)).resolves.toMatchObject({ plan: 'shared' })
    })

    it.each([
      ['incomplete', 'pending'],
      ['incomplete_expired', 'pending'],
      ['canceled', 'pending']
    ])(
      'keeps a sign-up whose first payment is "%s" as %s',
      async (status, expected) => {
        const accountId = await signUp()
        const { id } = fake.subscribe(soldTo(accountId), {
          status,
          paidAt: null
        })
        await syncStripeSubscription(database, id)
        await expect(getRow(accountId)).resolves.toMatchObject({
          status: expected
        })
      }
    )

    it('starts the lapse when the subscription ended, and only once', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      subscription.status = 'past_due'
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'past_due',
        lapsedAt: null
      })
      const ended = Math.floor(Date.now() / 1000) * 1000 - 3 * DAY_MS
      subscription.status = 'canceled'
      subscription.endedAt = ended
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'canceled',
        lapsedAt: ended
      })
      subscription.endedAt = ended + DAY_MS
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        lapsedAt: ended
      })
    })

    it('goes by the newer subscription when the old one ends late', async () => {
      const accountId = await signUp()
      const old = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, old.id)
      fake.end(old)
      await syncStripeSubscription(database, old.id)
      const next = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, next.id)
      await syncStripeSubscription(database, old.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active',
        lapsedAt: null,
        providerSubscriptionId: next.id
      })
      expect(fake.refunds).toHaveLength(0)
    })

    it('pays a second subscription back and ends it', async () => {
      const accountId = await signUp()
      const first = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, first.id)
      const second = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, second.id)
      await syncStripeSubscription(database, second.id)
      expect(fake.refunds).toHaveLength(1)
      expect(second.status).toBe('canceled')
      expect(first.status).toBe('active')
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active',
        providerSubscriptionId: first.id
      })
    })

    it('leaves a plan an admin granted, and pays back what was charged', async () => {
      const accountId = await signUp()
      await database.saveBillingSubscription({
        accountId,
        plan: 'domain',
        status: 'active',
        provider: 'manual'
      })
      const { id } = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, id)
      expect(fake.refunds).toHaveLength(1)
      // Stripe tells about the end too, and about one that never began.
      await syncStripeSubscription(database, id)
      await syncStripeSubscription(
        database,
        fake.subscribe(soldTo(accountId), {
          status: 'incomplete',
          paidAt: null
        }).id
      )
      await expect(getRow(accountId)).resolves.toMatchObject({
        plan: 'domain',
        provider: 'manual',
        status: 'active',
        lapsedAt: null
      })
    })

    it.each(['ended', 'still charged'])(
      'leaves a plan an admin granted to a member whose own subscription is %s',
      async (state) => {
        const accountId = await signUp()
        const own = fake.subscribe(soldTo(accountId))
        await syncStripeSubscription(database, own.id)
        if (state === 'ended') {
          fake.end(own)
          await syncStripeSubscription(database, own.id)
        }
        await database.saveBillingSubscription({
          accountId,
          plan: 'domain',
          status: 'active',
          provider: 'manual'
        })
        const granted = await getRow(accountId)
        expect(granted).toMatchObject({ providerSubscriptionId: own.id })

        await refreshStripeSubscription(database, accountId)
        await syncStripeSubscription(database, own.id)
        await syncStripeSubscription(database, own.id)
        await expect(getRow(accountId)).resolves.toEqual(granted)
        expect(own.status).toBe('canceled')
        expect(fake.refunds).toHaveLength(state === 'ended' ? 0 : 1)
      }
    )

    it('starts no lapse for an account that has no plan', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await db
        .deleteFrom('billing_subscriptions')
        .where('accountId', '=', accountId)
        .execute()
      fake.end(subscription)
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toBeNull()
    })

    it('waits for the money of a payment that takes days', async () => {
      const accountId = await signUp()
      const { id, invoice } = fake.subscribe(soldTo(accountId), {
        isPaid: false
      })
      await syncStripeSubscription(database, id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'pending',
        paidPeriods: 0
      })
      fake.invoices.get(invoice!)!.status = 'paid'
      await syncStripeSubscription(database, id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active',
        paidPeriods: 1
      })
    })

    it('ends a second subscription only once its money is there to pay back', async () => {
      const accountId = await signUp()
      await syncStripeSubscription(
        database,
        fake.subscribe(soldTo(accountId)).id
      )
      const second = fake.subscribe(soldTo(accountId), { isPaid: false })
      await syncStripeSubscription(database, second.id)
      expect(second.status).toBe('active')
      fake.invoices.get(second.invoice!)!.status = 'paid'
      await syncStripeSubscription(database, second.id)
      expect(second.status).toBe('canceled')
      expect(fake.refunds).toHaveLength(1)
    })

    it('keeps the interval and an end that is planned', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId), {
        price: 'price_sy',
        interval: 'year'
      })
      subscription.cancelAtPeriodEnd = true
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        billingInterval: 'year',
        cancelAtPeriodEnd: true,
        status: 'active'
      })
    })

    it('ends what is charged for an account that is gone, paying back 14 days', async () => {
      const recent = fake.subscribe(soldTo('gone-1'))
      const old = fake.subscribe(soldTo('gone-2'), {
        paidAt: Date.now() - 15 * DAY_MS
      })
      await syncStripeSubscription(database, recent.id)
      await syncStripeSubscription(database, old.id)
      expect([recent.status, old.status]).toEqual(['canceled', 'canceled'])
      expect(fake.refunds).toHaveLength(1)
    })

    it('tries the end again when it failed after the refund', async () => {
      const { id } = fake.subscribe(soldTo('gone-3'))
      let isDown = true
      fake.onCall(({ method }) => {
        if (method === 'DELETE' && isDown) throw new Error('reset')
      })
      await expect(syncStripeSubscription(database, id)).rejects.toThrow()
      isDown = false
      await syncStripeSubscription(database, id)
      expect(fake.refunds).toHaveLength(1)
      const refunds = fake.calls.filter(({ path }) => path === 'refunds')
      expect(refunds.map(({ headers }) => headers['Idempotency-Key'])).toEqual([
        `refund-${fake.refunds[0]}`,
        `refund-${fake.refunds[0]}`
      ])
    })

    it('tries again while Stripe works on the same refund', async () => {
      const { id, invoice } = fake.subscribe(soldTo('gone-busy'))
      fake.failOn('refunds', 409, {
        error: { code: 'idempotency_key_in_use' }
      })
      await expect(syncStripeSubscription(database, id)).rejects.toThrow('409')
      await expect(
        database.getBillingEventStatus({
          provider: 'stripe',
          eventId: `refund-${fake.invoices.get(invoice!)!.paymentIntent}`
        })
      ).resolves.toBeNull()
    })

    it('ends a subscription whose payment cannot be paid back, and writes that down', async () => {
      const subscription = fake.subscribe(soldTo('gone-4'))
      const intent = fake.invoices.get(subscription.invoice!)!.paymentIntent
      fake.unrefundable.add(intent)
      await syncStripeSubscription(database, subscription.id)
      expect(subscription.status).toBe('canceled')
      await expect(
        database.getBillingEventStatus({
          provider: 'stripe',
          eventId: `refund-${intent}`
        })
      ).resolves.toBe('failed')
    })

    it.each([429, 500])(
      'does not end it when the refund may work later (%i)',
      async (status) => {
        const subscription = fake.subscribe(soldTo('gone-5'))
        fake.failOn('refunds', status)
        await expect(
          syncStripeSubscription(database, subscription.id)
        ).rejects.toThrow()
        expect(subscription.status).toBe('active')
      }
    )

    it('never touches what was sold without the mark of a checkout here', async () => {
      const accountId = await signUp()
      const free = await signUp()
      const sold = [
        fake.subscribe({ accountId: 'unknown' }),
        fake.subscribe({ accountId, plan: 'domain' }),
        fake.subscribe({ accountId: free }, { status: 'trialing' })
      ]
      for (const { id } of sold) {
        await expect(syncStripeSubscription(database, id)).resolves.toBeNull()
      }
      expect(sold.map(({ status }) => status)).toEqual([
        'active',
        'active',
        'trialing'
      ])
      expect(fake.refunds).toHaveLength(0)
      for (const id of [accountId, free]) {
        await expect(getRow(id)).resolves.toMatchObject({
          status: 'pending',
          plan: 'shared'
        })
      }
    })

    it('still knows its subscriptions after the server changed its host', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      subscription.metadata.server = 'old.test'
      fake.end(subscription)
      await syncStripeSubscription(database, subscription.id)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'canceled'
      })
    })

    it('never touches what another server sold through the same Stripe account', async () => {
      const subscription = fake.subscribe({
        ...soldTo('theirs'),
        server: 'other.test'
      })
      const unrelated = fake.subscribe({})
      await expect(
        syncStripeSubscription(database, subscription.id)
      ).resolves.toBeNull()
      await expect(
        syncStripeSubscription(database, unrelated.id)
      ).resolves.toBeNull()
      expect([subscription.status, unrelated.status]).toEqual([
        'active',
        'active'
      ])
      expect(fake.refunds).toHaveLength(0)
    })

    it('leaves the plan alone when Stripe does not know the subscription', async () => {
      const accountId = await signUp()
      const { id } = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, id)
      fake.forget(id)
      await expect(syncStripeSubscription(database, id)).resolves.toBeNull()
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active'
      })
    })

    it('calls off a deletion the lapse had scheduled', async () => {
      const accountId = await signUp()
      const subscription = await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe',
        paidPeriods: 1,
        lapsedAt: Date.now() - 95 * DAY_MS
      })
      await database.saveLapseNotice({
        subscription,
        lapseNotice: 'delete_final'
      })
      const actor = await getActor(accountId)
      await database.scheduleActorDeletion({
        actorId: actor.id,
        scheduledAt: null
      })
      await syncStripeSubscription(
        database,
        fake.subscribe(soldTo(accountId)).id
      )
      expect((await getActor(accountId)).deletionStatus).toBeFalsy()
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active',
        lapsedAt: null,
        lapseNotice: null
      })
    })

    it('tries again to call off a deletion when that failed', async () => {
      const accountId = await signUp()
      const [profile] = await database.getActorsForAccount({ accountId })
      await database.scheduleActorDeletion({
        actorId: profile.id,
        scheduledAt: new Date()
      })
      const subscription = await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe',
        lapsedAt: Date.now() - 100 * DAY_MS
      })
      await database.saveLapseNotice({
        subscription,
        lapseNotice: 'delete_final'
      })
      const { id } = fake.subscribe(soldTo(accountId))
      const flaky = {
        ...database,
        cancelActorDeletion: vi.fn().mockRejectedValue(new Error('down'))
      }
      await expect(syncStripeSubscription(flaky, id)).rejects.toThrow('down')
      await syncStripeSubscription(database, id)
      const [after] = await database.getActorsForAccount({ accountId })
      expect(after.deletionStatus).toBeFalsy()
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active'
      })
    })

    it('pays back what comes in once the account is being deleted', async () => {
      const accountId = await signUp()
      const [profile] = await database.getActorsForAccount({ accountId })
      await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe',
        lapsedAt: Date.now() - 100 * DAY_MS
      })
      await database.scheduleActorDeletion({
        actorId: profile.id,
        scheduledAt: null
      })
      await database.startActorDeletion({ actorId: profile.id })
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      expect(fake.refunds).toHaveLength(1)
      expect(subscription.status).toBe('canceled')
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'canceled'
      })
    })

    it('saves what is true last when two events come at once', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      let reads = 0
      fake.onCall(({ path }) => {
        // The subscription ends while the first event is being applied.
        if (path === `subscriptions/${subscription.id}` && ++reads === 3) {
          subscription.status = 'canceled'
          subscription.endedAt = Date.now()
        }
      })
      await Promise.all([
        syncStripeSubscription(database, subscription.id),
        syncStripeSubscription(database, subscription.id)
      ])
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'canceled'
      })
    })
  })

  describe('recoverStripeSubscription', () => {
    it('finds a payment this server was never told about', async () => {
      const accountId = await signUp()
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(false)
      fake.subscribe(soldTo(accountId), { status: 'canceled' })
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(false)
      fake.subscribe(soldTo(accountId))
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(true)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active'
      })
    })

    it('counts a payment still on its way, but not one of another server', async () => {
      const accountId = await signUp()
      fake.subscribe({ ...soldTo(accountId), server: 'other.test' })
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(false)
      fake.subscribe(soldTo(accountId), { isPaid: false })
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(true)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'pending'
      })
    })

    it('pays one of two payments nobody told about back', async () => {
      const accountId = await signUp()
      const both = [
        fake.subscribe(soldTo(accountId)),
        fake.subscribe(soldTo(accountId))
      ]
      await expect(
        recoverStripeSubscription(database, accountId)
      ).resolves.toBe(true)
      expect(both.map(({ status }) => status).sort()).toEqual([
        'active',
        'canceled'
      ])
      expect(fake.refunds).toHaveLength(1)
    })

    it('says so when Stripe does not answer', async () => {
      fake.failOn('subscriptions/search', 503)
      await expect(recoverStripeSubscription(database, 'any')).rejects.toThrow()
    })
  })

  describe('endStripeSubscription', () => {
    it('pays back 14 days and saves the end', async () => {
      const [recent, old] = [await signUp(), await signUp()]
      const ended = [
        fake.subscribe(soldTo(recent)),
        fake.subscribe(soldTo(old), { paidAt: Date.now() - 15 * DAY_MS })
      ]
      for (const [index, accountId] of [recent, old].entries()) {
        const { id } = ended[index]
        await syncStripeSubscription(database, id)
        await endStripeSubscription(database, accountId, id)
        await endStripeSubscription(database, accountId, id)
        await expect(getRow(accountId)).resolves.toMatchObject({
          status: 'canceled'
        })
      }
      expect(fake.refunds).toHaveLength(1)
    })
  })

  describe('refreshStripeSubscription', () => {
    it('applies the checkout the member comes back from', async () => {
      const accountId = await signUp()
      const { id } = fake.subscribe(soldTo(accountId))
      fake.checkouts.set('cs_1', {
        client_reference_id: accountId,
        subscription: id
      })
      await refreshStripeSubscription(database, accountId, 'cs_1')
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active'
      })
    })

    it('goes by the plan it has when the checkout is not known', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      subscription.status = 'past_due'
      await refreshStripeSubscription(database, accountId, 'cs_unknown')
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'past_due'
      })
    })

    it.each([
      ['without a checkout', undefined],
      ['with the checkout from before', 'cs_old']
    ])('finds a newer payment nobody told about, %s', async (_, checkoutId) => {
      const accountId = await signUp()
      const old = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, old.id)
      fake.end(old)
      await syncStripeSubscription(database, old.id)
      fake.checkouts.set('cs_old', {
        client_reference_id: accountId,
        subscription: old.id
      })
      const next = fake.subscribe(soldTo(accountId))
      await refreshStripeSubscription(database, accountId, checkoutId)
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'active',
        providerSubscriptionId: next.id
      })
    })

    it('puts off nothing that is due for a plan nobody pays for', async () => {
      const accountId = await signUp()
      const subscription = fake.subscribe(soldTo(accountId))
      await syncStripeSubscription(database, subscription.id)
      fake.end(subscription)
      await syncStripeSubscription(database, subscription.id)
      const lapsed = await getRow(accountId)
      await new Promise((resolve) => setTimeout(resolve, 5))
      await refreshStripeSubscription(database, accountId)
      // `updatedAt` too: the days a warning promises count from it.
      await expect(getRow(accountId)).resolves.toEqual(lapsed)
    })

    it('gives nothing for a payment link that names the account', async () => {
      const accountId = await signUp()
      const { id } = fake.subscribe({})
      fake.checkouts.set('cs_3', {
        client_reference_id: accountId,
        subscription: id
      })
      await refreshStripeSubscription(database, accountId, 'cs_3')
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'pending'
      })
    })

    it("takes nothing from somebody else's checkout", async () => {
      const [payer, other] = [await signUp(), await signUp()]
      const { id } = fake.subscribe(soldTo(payer))
      fake.checkouts.set('cs_2', {
        client_reference_id: payer,
        subscription: id
      })
      await refreshStripeSubscription(database, other, 'cs_2')
      await expect(getRow(other)).resolves.toMatchObject({ status: 'pending' })
      await expect(getRow(payer)).resolves.toMatchObject({ status: 'pending' })
    })
  })
})
