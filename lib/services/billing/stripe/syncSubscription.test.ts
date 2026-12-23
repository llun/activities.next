import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Actor } from '@/lib/types/domain/actor'

import { createCheckout, createPortalUrl } from './checkout'
import { createFakeStripe } from './fakeStripe.testUtils'
import {
  cancelStripeSubscription,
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
  const { database, prepare, destroy } = createTestDatabase()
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
          'https://pay.example/settings/billing?checkout={CHECKOUT_SESSION_ID}'
      })
      expect(sent).not.toHaveProperty('customer')
      // Nothing is given before it is paid.
      await expect(getRow(accountId)).resolves.toMatchObject({
        status: 'pending'
      })
    })

    it('keeps the customer of a member who comes back', async () => {
      const accountId = await signUp()
      const { id } = fake.subscribe(soldTo(accountId), { customer: 'cus_back' })
      await syncStripeSubscription(database, id)
      await cancelStripeSubscription(id)
      await syncStripeSubscription(database, id)
      fake.calls.length = 0
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_MANAGED_PAYMENTS', 'false')
      await createCheckout(database, await getActor(accountId), 'month')
      const sent = Object.fromEntries(fake.calls[0].params)
      expect(sent.customer).toBe('cus_back')
      expect(sent).not.toHaveProperty('customer_email')
      expect(sent).not.toHaveProperty('managed_payments[enabled]')
    })

    it('refuses who has nothing to pay', async () => {
      const paid = await signUp()
      await syncStripeSubscription(database, fake.subscribe(soldTo(paid)).id)
      const noPrice = await signUp('domain')
      const deleting = await signUp()
      const actor = await getActor(deleting)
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
      return_url: 'https://pay.example/settings/billing'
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
      await cancelStripeSubscription(old.id)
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
      await expect(getRow(accountId)).resolves.toMatchObject({
        plan: 'domain',
        provider: 'manual'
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

    it('says so when Stripe does not answer', async () => {
      fake.failOn('subscriptions/search', 503)
      await expect(
        recoverStripeSubscription(database, 'any')
      ).rejects.toThrow()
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
