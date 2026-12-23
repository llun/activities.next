import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import * as billingMigration from '@/migrations/20261223090856_add_billing'

describe('BillingDatabase', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  const createAccount = async (username: string) =>
    database.createAccount({
      email: `${username}@example.com`,
      username,
      domain: 'pay.example',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  it('returns null for an account without a plan', async () => {
    const accountId = await createAccount('noplan')
    await expect(
      database.getBillingSubscription({ accountId })
    ).resolves.toBeNull()
  })

  it('creates the row once and keeps what an update leaves out', async () => {
    const accountId = await createAccount('subscriber')
    const created = await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'pending',
      provider: 'stripe'
    })
    expect(created).toMatchObject({
      accountId,
      plan: 'shared',
      billingInterval: null,
      status: 'pending',
      providerCustomerId: null,
      providerSubscriptionId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      paidPeriods: 0,
      lapsedAt: null
    })

    const currentPeriodEnd = Date.UTC(2027, 1, 1)
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      billingInterval: 'month',
      status: 'active',
      provider: 'stripe',
      providerCustomerId: 'cus_1',
      providerSubscriptionId: 'sub_1',
      currentPeriodEnd,
      cancelAtPeriodEnd: true,
      paidPeriods: 1
    })
    const lapsedAt = Date.UTC(2027, 1, 2)
    await expect(
      database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe',
        lapsedAt
      })
    ).resolves.toMatchObject({
      billingInterval: 'month',
      status: 'canceled',
      providerCustomerId: 'cus_1',
      providerSubscriptionId: 'sub_1',
      currentPeriodEnd,
      cancelAtPeriodEnd: true,
      paidPeriods: 1,
      lapsedAt,
      createdAt: created.createdAt
    })

    await expect(
      database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe'
      })
    ).resolves.toMatchObject({ lapsedAt })

    // An admin grant over a lapsed subscription must not stay lapsed.
    await expect(
      database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'active',
        provider: 'manual'
      })
    ).resolves.toMatchObject({ status: 'active', lapsedAt: null })
  })

  it('dates a cancellation that comes without a time', async () => {
    const accountId = await createAccount('undated')
    const before = Date.now()
    const canceled = await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe'
    })
    expect(canceled.lapsedAt).toBeGreaterThanOrEqual(before)
  })

  it('refuses one provider subscription on two accounts', async () => {
    const [first, second] = [
      await createAccount('first'),
      await createAccount('second')
    ]
    const params = {
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_shared'
    } as const
    await database.saveBillingSubscription({ ...params, accountId: first })
    await expect(
      database.saveBillingSubscription({ ...params, accountId: second })
    ).rejects.toThrow()
  })

  it('stores the plan a domain asks new accounts to pay for', async () => {
    await database.createServedDomain({ domain: 'free.example' })
    await expect(
      database.getServedDomain({ domain: 'free.example' })
    ).resolves.toMatchObject({ signupPlan: null })

    await database.createServedDomain({
      domain: 'paid.example',
      signupPlan: 'shared'
    })
    await expect(
      database.updateServedDomain({ domain: 'paid.example', status: 'on' })
    ).resolves.toMatchObject({ signupPlan: 'shared' })
    await expect(
      database.updateServedDomain({ domain: 'paid.example', signupPlan: null })
    ).resolves.toMatchObject({ signupPlan: null })
  })

  it('rolls the migration down and up again', async () => {
    await billingMigration.down(db)
    await billingMigration.down(db)
    const tables = (await db.introspection.getTables()).map(({ name }) => name)
    expect(tables).not.toContain('billing_subscriptions')
    expect(tables).not.toContain('billing_events')

    await billingMigration.up(db)
    await billingMigration.up(db)
    await expect(
      database.getServedDomain({ domain: 'paid.example' })
    ).resolves.toMatchObject({ signupPlan: null })
    await expect(
      database.getBillingSubscription({ accountId: 'missing' })
    ).resolves.toBeNull()
  })
})
