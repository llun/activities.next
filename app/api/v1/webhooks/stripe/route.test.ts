import crypto from 'node:crypto'

import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { createFakeStripe } from '@/lib/services/billing/stripe/fakeStripe.testUtils'

import { POST } from './route'

const mocks = vi.hoisted(() => ({
  stripe: null as ReturnType<typeof createFakeStripe> | null,
  database: null as Database | null
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => mocks.stripe!.fetch(options)
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => mocks.database }))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.test' }),
  getBaseURL: () => 'https://llun.test'
}))

const SECRET = 'whsec_test'

describe('POST /api/v1/webhooks/stripe', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  const fake = createFakeStripe()
  let sequence = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    mocks.stripe = fake
    mocks.database = database
  })
  beforeEach(() => {
    fake.reset()
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET', SECRET)
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  afterAll(async () => {
    await destroy()
  })

  const signUp = async () => {
    const username = `hooked${++sequence}`
    const accountId = await database.createAccount({
      email: `${username}@mail.example`,
      username,
      domain: 'llun.test',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'pending',
      provider: 'stripe'
    })
    return accountId
  }
  const getStatus = async (accountId: string) =>
    (await database.getBillingSubscription({ accountId }))?.status
  const getEvent = (eventId: string) =>
    db
      .selectFrom('billing_events')
      .selectAll()
      .where('eventId', '=', eventId)
      .executeTakeFirst()

  const send = async (event: object | string, secret = SECRET) => {
    const payload = typeof event === 'string' ? event : JSON.stringify(event)
    const time = Math.floor(Date.now() / 1000)
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`${time}.${payload}`)
      .digest('hex')
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/webhooks/stripe', {
        method: 'POST',
        headers: { 'Stripe-Signature': `t=${time},v1=${signature}` },
        body: payload
      }),
      { params: Promise.resolve({}) }
    )
    return response.status
  }
  const event = (type: string, object: object) => ({
    id: `evt_${++sequence}`,
    type,
    data: { object }
  })
  const soldTo = (accountId: string) => ({
    server: 'llun.test',
    accountId,
    plan: 'shared'
  })

  it('applies each kind of event by asking Stripe', async () => {
    const events = [
      (id: string) => event('customer.subscription.updated', { id }),
      (id: string) =>
        event('checkout.session.completed', { subscription: { id } }),
      (id: string) =>
        event('invoice.paid', {
          parent: { subscription_details: { subscription: id } }
        })
    ]
    for (const create of events) {
      const accountId = await signUp()
      const sent = create(fake.subscribe(soldTo(accountId)).id)
      await expect(send(sent)).resolves.toBe(200)
      await expect(getStatus(accountId)).resolves.toBe('active')
      await expect(getEvent(sent.id)).resolves.toMatchObject({
        provider: 'stripe',
        type: sent.type,
        status: 'done',
        accountId,
        error: null
      })
    }
  })

  it('finds the account through the checkout when the subscription does not name it', async () => {
    const [ours, theirs] = [await signUp(), await signUp()]
    const complete = (accountId: string, server: string) =>
      send(
        event('checkout.session.completed', {
          subscription: fake.subscribe({}).id,
          client_reference_id: accountId,
          metadata: { server }
        })
      )
    await expect(complete(ours, 'llun.test')).resolves.toBe(200)
    await expect(complete(theirs, 'other.test')).resolves.toBe(200)
    await expect(getStatus(ours)).resolves.toBe('active')
    await expect(getStatus(theirs)).resolves.toBe('pending')
  })

  it('works an event off once', async () => {
    const accountId = await signUp()
    const { id } = fake.subscribe(soldTo(accountId))
    const sent = event('customer.subscription.created', { id })
    await send(sent)
    fake.calls.length = 0
    await expect(send(sent)).resolves.toBe(200)
    expect(fake.calls).toHaveLength(0)
  })

  it('asks for the event again when Stripe could not be read', async () => {
    const accountId = await signUp()
    const { id } = fake.subscribe(soldTo(accountId))
    const sent = event('customer.subscription.created', { id })
    fake.failOn('subscriptions', 503)
    await expect(send(sent)).resolves.toBe(500)
    await expect(getEvent(sent.id)).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('503')
    })
    fake.failOn('nothing', 0)
    await expect(send(sent)).resolves.toBe(200)
    await expect(getStatus(accountId)).resolves.toBe('active')
    await expect(getEvent(sent.id)).resolves.toMatchObject({
      status: 'done',
      error: null
    })
  })

  it('takes an event about nothing it sells', async () => {
    await expect(send(event('charge.succeeded', {}))).resolves.toBe(200)
    await expect(send(event('invoice.paid', {}))).resolves.toBe(200)
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses what Stripe did not sign, and writes nothing down', async () => {
    const accountId = await signUp()
    const { id } = fake.subscribe(soldTo(accountId))
    const sent = event('customer.subscription.created', { id })
    await expect(send(sent, 'whsec_other')).resolves.toBe(400)
    await expect(getEvent(sent.id)).resolves.toBeUndefined()
    await expect(getStatus(accountId)).resolves.toBe('pending')
    expect(fake.calls).toHaveLength(0)
  })

  it('refuses a body that is no event or far too large', async () => {
    await expect(send('not json')).resolves.toBe(400)
    await expect(send({ id: 'evt_x' })).resolves.toBe(400)
    await expect(send(`"${'a'.repeat(1024 * 1024)}"`)).resolves.toBe(413)
  })

  it.each([
    'ACTIVITIES_BILLING_STRIPE_SECRET_KEY',
    'ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET'
  ])('is not there without %s', async (name) => {
    vi.stubEnv(name, '')
    await expect(
      send(event('invoice.paid', {}), name.includes('WEBHOOK') ? '' : SECRET)
    ).resolves.toBe(404)
  })
})
