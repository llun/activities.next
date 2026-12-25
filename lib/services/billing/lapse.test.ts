import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { sendMail } from '@/lib/services/email'

import { DAY_MS } from './access'
import { getLapseStep, sweepLapsedPlans } from './lapse'
import { withBillingLock } from './lock'
import { createFakeStripe } from './stripe/fakeStripe.testUtils'

const config = vi.hoisted(() => ({
  host: 'llun.test',
  email: { type: 'smtp', serviceFromAddress: 'noreply@llun.test' } as
    object | undefined
}))
vi.mock('@/lib/config', async () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => config
}))
vi.mock('@/lib/services/email', () => ({ sendMail: vi.fn() }))
const stripe = vi.hoisted(() => ({
  current: null as ReturnType<typeof createFakeStripe> | null
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => stripe.current!.fetch(options)
}))

const START = Date.UTC(2027, 0, 1)

describe('getLapseStep', () => {
  const step = (
    day: number,
    lapseNotice: Parameters<typeof getLapseStep>[0]['lapseNotice'],
    noticeDay = 0
  ) =>
    getLapseStep(
      { lapsedAt: START, lapseNotice, updatedAt: START + noticeDay * DAY_MS },
      START + day * DAY_MS
    )

  it.each([
    [0, null, 0, 'stopped'],
    [1, 'stopped', 0, null],
    [14, 'stopped', 0, 'read_only'],
    [44, 'read_only', 14, null],
    [45, 'read_only', 14, 'frozen'],
    [76, 'frozen', 45, 'delete_soon'],
    [86, 'delete_soon', 76, null],
    [87, 'delete_soon', 76, 'delete_final'],
    [89, 'delete_final', 87, null],
    [90, 'delete_final', 87, 'delete']
  ] as const)(
    'on day %i after "%s" of day %i: %s',
    (day, notice, noticeDay, expected) => {
      expect(step(day, notice, noticeDay)).toBe(expected)
    }
  )

  it('sends one email for the state an account is in, not for each it missed', () => {
    expect(step(50, null)).toBe('frozen')
  })

  it('never deletes before both warnings and the days they promise', () => {
    // The sweep did not run for half a year.
    expect(step(180, null)).toBe('delete_soon')
    expect(step(181, 'delete_soon', 180)).toBeNull()
    expect(step(191, 'delete_soon', 180)).toBe('delete_final')
    expect(step(193, 'delete_final', 191)).toBeNull()
    expect(step(194, 'delete_final', 191)).toBe('delete')
  })

  it('has nothing to do for an account that is paid', () => {
    expect(
      getLapseStep(
        { lapsedAt: null, lapseNotice: null, updatedAt: START },
        START + 400 * DAY_MS
      )
    ).toBeNull()
  })
})

describe('sweepLapsedPlans', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  const fake = createFakeStripe()
  let sequence = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  beforeEach(async () => {
    vi.mocked(sendMail).mockReset()
    config.email = { type: 'smtp', serviceFromAddress: 'noreply@llun.test' }
    await db.deleteFrom('billing_subscriptions').execute()
    fake.reset()
    stripe.current = fake
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', 'price_sm')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await destroy()
  })

  const createAccount = async () => {
    const username = `lapsed${++sequence}`
    const accountId = await database.createAccount({
      email: `${username}@mail.example`,
      username,
      domain: 'llun.test',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    return accountId
  }

  const lapse = async (accountId: string, daysAgo: number) =>
    database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe',
      paidPeriods: 1,
      lapsedAt: Date.now() - daysAgo * DAY_MS
    })
  const getNotice = async (accountId: string) =>
    (await database.getBillingSubscription({ accountId }))?.lapseNotice
  const subjects = () =>
    vi.mocked(sendMail).mock.calls.map(([message]) => message.subject)

  it('emails once for each state', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 15)
    await sweepLapsedPlans(database)
    await sweepLapsedPlans(database)
    expect(subjects()).toEqual(['Your llun.test account is now read-only'])
    await expect(getNotice(accountId)).resolves.toBe('read_only')

    await sweepLapsedPlans(database, Date.now() + 31 * DAY_MS)
    expect(subjects()).toHaveLength(2)
    await expect(getNotice(accountId)).resolves.toBe('frozen')
  })

  it('starts over when the plan is paid again', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 15)
    await sweepLapsedPlans(database)
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'active',
      provider: 'stripe'
    })
    await expect(getNotice(accountId)).resolves.toBeNull()
    await sweepLapsedPlans(database, Date.now() + 400 * DAY_MS)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('tries again when the email could not be sent', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 1)
    vi.mocked(sendMail).mockRejectedValueOnce(new Error('down'))
    await sweepLapsedPlans(database)
    await expect(getNotice(accountId)).resolves.toBeNull()
    await sweepLapsedPlans(database)
    await expect(getNotice(accountId)).resolves.toBe('stopped')
  })

  it('goes on with the next account when one fails', async () => {
    const [first, second] = [await createAccount(), await createAccount()]
    await lapse(first, 2)
    await lapse(second, 1)
    vi.mocked(sendMail).mockRejectedValueOnce(new Error('down'))
    await sweepLapsedPlans(database)
    await expect(getNotice(second)).resolves.toBe('stopped')
  })

  it('warns and deletes nobody on a server that cannot send mail', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 400)
    config.email = undefined
    await sweepLapsedPlans(database)
    await expect(getNotice(accountId)).resolves.toBeNull()
    const [profile] = await database.getActorsForAccount({ accountId })
    expect(profile.deletionStatus).toBeFalsy()
  })

  it('schedules every profile for deletion, then removes the account', async () => {
    const accountId = await createAccount()
    const secondId = await database.createActorForAccount({
      accountId,
      username: `second${sequence}`,
      domain: 'llun.test',
      privateKey: 'private',
      publicKey: 'public'
    })
    const subscription = await lapse(accountId, 100)
    await database.saveLapseNotice({
      subscription,
      lapseNotice: 'delete_final'
    })
    await sweepLapsedPlans(database, Date.now() + 2 * DAY_MS)
    expect(
      (await database.getActorsScheduledForDeletion({ beforeDate: new Date() }))
        .length
    ).toBe(0)

    await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
    const profiles = await database.getActorsForAccount({ accountId })
    expect(profiles.map(({ deletionStatus }) => deletionStatus)).toEqual([
      'scheduled',
      'scheduled'
    ])
    expect(profiles.map(({ id }) => id)).toContain(secondId)
    await expect(
      database.getAccountFromId({ id: accountId })
    ).resolves.toBeTruthy()

    for (const profile of profiles) {
      await database.scheduleActorDeletion({
        actorId: profile.id,
        scheduledAt: null
      })
      await database.startActorDeletion({ actorId: profile.id })
      await database.deleteActorData({ actorId: profile.id })
    }
    await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
    await expect(
      database.getAccountFromId({ id: accountId })
    ).resolves.toBeFalsy()
    await expect(
      database.getBillingSubscription({ accountId })
    ).resolves.toBeNull()
  })

  it('deletes nobody who paid while the sweep was busy with others', async () => {
    const [slow, late] = [await createAccount(), await createAccount()]
    await lapse(slow, 101)
    const subscription = await lapse(late, 100)
    await database.saveLapseNotice({
      subscription,
      lapseNotice: 'delete_final'
    })
    vi.mocked(sendMail).mockImplementationOnce(async () => {
      await database.saveBillingSubscription({
        accountId: late,
        plan: 'shared',
        status: 'active',
        provider: 'stripe'
      })
    })
    await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
    expect(sendMail).toHaveBeenCalledTimes(1)
    const [profile] = await database.getActorsForAccount({ accountId: late })
    expect(profile.deletionStatus).toBeFalsy()
  })

  it('waits for a payment that is being saved', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 15)
    const sweep = withBillingLock(database, accountId, async () => {
      const running = sweepLapsedPlans(database)
      await new Promise((resolve) => setTimeout(resolve, 50))
      await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'active',
        provider: 'stripe'
      })
      return { running }
    })
    await (
      await sweep
    ).running
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('warns again rather than count a warning that was not saved as sent', async () => {
    const accountId = await createAccount()
    await lapse(accountId, 80)
    const save = vi
      .spyOn(database, 'saveLapseNotice')
      .mockRejectedValueOnce(new Error('down'))
    await sweepLapsedPlans(database)
    save.mockRestore()
    await expect(getNotice(accountId)).resolves.toBeNull()
    await sweepLapsedPlans(database)
    expect(sendMail).toHaveBeenCalledTimes(2)
    await expect(getNotice(accountId)).resolves.toBe('delete_soon')
  })

  it('never touches an account without a plan', async () => {
    const accountId = await createAccount()
    await sweepLapsedPlans(database, Date.now() + 400 * DAY_MS)
    expect(sendMail).not.toHaveBeenCalled()
    const [profile] = await database.getActorsForAccount({ accountId })
    expect(profile.deletionStatus).toBeFalsy()
  })

  it('refuses to remove an account that has a profile', async () => {
    const accountId = await createAccount()
    await expect(
      database.deleteAccountWithoutProfiles({ accountId })
    ).resolves.toBe(false)
    await expect(
      database.getAccountFromId({ id: accountId })
    ).resolves.toBeTruthy()
  })

  it('saves no notice over a row somebody else changed', async () => {
    const accountId = await createAccount()
    const subscription = await lapse(accountId, 15)
    const saveNotice = () =>
      database.saveLapseNotice({ subscription, lapseNotice: 'read_only' })
    await expect(saveNotice()).resolves.toBe(true)
    await expect(saveNotice()).resolves.toBe(false)
  })

  it('leaves a plan an admin granted alone', async () => {
    const accountId = await createAccount()
    await database.saveBillingSubscription({
      accountId,
      plan: 'shared',
      status: 'canceled',
      provider: 'manual',
      lapsedAt: Date.now() - 400 * DAY_MS
    })
    await sweepLapsedPlans(database)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('removes a sign-up nobody paid for after two days, and only that', async () => {
    const [unpaid, approved, paidBefore] = [
      await createAccount(),
      await createAccount(),
      await createAccount()
    ]
    for (const accountId of [unpaid, approved, paidBefore]) {
      await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'pending',
        provider: 'stripe',
        paidPeriods: accountId === paidBefore ? 1 : 0
      })
    }
    await db
      .updateTable('accounts')
      .set({ approvedAt: null })
      .where('id', 'in', [unpaid, paidBefore])
      .execute()
    const exists = async (id: string) =>
      Boolean(await database.getAccountFromId({ id }))

    await sweepLapsedPlans(database, Date.now() + 1.9 * DAY_MS)
    await expect(exists(unpaid)).resolves.toBe(true)
    await sweepLapsedPlans(database, Date.now() + 2.1 * DAY_MS)
    await expect(exists(unpaid)).resolves.toBe(false)
    await expect(exists(approved)).resolves.toBe(true)
    await expect(exists(paidBefore)).resolves.toBe(true)
  })

  describe('with Stripe', () => {
    const soldTo = (accountId: string) => ({ server: 'llun.test', accountId })
    const getRow = (accountId: string) =>
      database.getBillingSubscription({ accountId })
    const getProfile = async (accountId: string) =>
      (await database.getActorsForAccount({ accountId }))[0]
    // What this server knew of a subscription before Stripe went on without it.
    const subscribe = async (accountId: string, currentPeriodEnd: number) => {
      const subscription = fake.subscribe(soldTo(accountId))
      await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'active',
        provider: 'stripe',
        providerSubscriptionId: subscription.id,
        paidPeriods: 1,
        currentPeriodEnd
      })
      return subscription
    }
    const signUpUnpaid = async () => {
      const accountId = await createAccount()
      await database.saveBillingSubscription({
        accountId,
        plan: 'shared',
        status: 'pending',
        provider: 'stripe'
      })
      await db
        .updateTable('accounts')
        .set({ approvedAt: null })
        .where('id', '=', accountId)
        .execute()
      return accountId
    }
    const warnedLapse = async () => {
      const accountId = await createAccount()
      const subscription = await lapse(accountId, 100)
      await database.saveLapseNotice({
        subscription,
        lapseNotice: 'delete_final'
      })
      return accountId
    }

    it('asks about a plan whose paid time ended without word', async () => {
      const [renewed, ended, current] = [
        await createAccount(),
        await createAccount(),
        await createAccount()
      ]
      const soon = Date.now() + DAY_MS
      await subscribe(renewed, soon)
      const over = await subscribe(ended, soon)
      over.status = 'canceled'
      over.endedAt = soon
      await subscribe(current, Date.now() + 20 * DAY_MS)

      await sweepLapsedPlans(database, Date.now() + 1.5 * DAY_MS)
      expect(fake.calls).toHaveLength(0)
      await sweepLapsedPlans(database, Date.now() + 2.5 * DAY_MS)
      await expect(getRow(renewed)).resolves.toMatchObject({
        status: 'active',
        currentPeriodEnd: expect.toSatisfy((time: number) => time > soon)
      })
      await expect(getRow(ended)).resolves.toMatchObject({
        status: 'canceled',
        lapsedAt: Math.floor(soon / 1000) * 1000
      })
      expect(fake.calls.some(({ path }) => path.includes('sub_3'))).toBe(false)
    })

    it('writes down a plan Stripe does not know, and goes on with the others', async () => {
      const [lost, ended] = [await createAccount(), await createAccount()]
      const soon = Date.now() + DAY_MS
      const { id } = await subscribe(lost, soon)
      fake.forget(id)
      fake.end(await subscribe(ended, soon))
      const sweep = () => sweepLapsedPlans(database, Date.now() + 3 * DAY_MS)
      const before = (await getRow(lost))!
      await new Promise((resolve) => setTimeout(resolve, 5))
      await sweep()
      await expect(getRow(ended)).resolves.toMatchObject({ status: 'canceled' })
      const after = (await getRow(lost))!
      expect(after).toEqual({ ...before, updatedAt: expect.any(Number) })
      expect(after.updatedAt).toBeGreaterThan(before.updatedAt)
      await expect(
        database.getBillingEventStatus({
          provider: 'stripe',
          eventId: `unknown-${id}`
        })
      ).resolves.toBe('failed')
    })

    it('neither asks nor deletes while the keys are missing', async () => {
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', '')
      const [lapsed, unpaid] = [await warnedLapse(), await signUpUnpaid()]
      await subscribe(await createAccount(), Date.now() + DAY_MS)
      await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
      expect(fake.calls).toHaveLength(0)
      expect((await getProfile(lapsed)).deletionStatus).toBeFalsy()
      await expect(
        database.getAccountFromId({ id: unpaid })
      ).resolves.toBeTruthy()
    })

    it('stops charging an account whose last profile is gone', async () => {
      const [gone, there] = [await createAccount(), await createAccount()]
      const later = Date.now() + 20 * DAY_MS
      const left = await subscribe(gone, later)
      const kept = await subscribe(there, later)
      const profile = await getProfile(gone)
      await database.scheduleActorDeletion({
        actorId: profile.id,
        scheduledAt: null
      })
      await database.startActorDeletion({ actorId: profile.id })
      await sweepLapsedPlans(database)
      expect(left.status).toBe('active')

      await database.deleteActorData({ actorId: profile.id })
      await sweepLapsedPlans(database)
      expect([left.status, kept.status]).toEqual(['canceled', 'active'])
      await expect(getRow(gone)).resolves.toMatchObject({ status: 'canceled' })
    })

    it('writes down a plan nobody can use that Stripe does not know, once', async () => {
      const gone = await createAccount()
      const { id } = await subscribe(gone, Date.now() + 20 * DAY_MS)
      fake.forget(id)
      await database.deleteActorData({ actorId: (await getProfile(gone)).id })
      await sweepLapsedPlans(database)
      await expect(getRow(gone)).resolves.toMatchObject({ status: 'canceled' })
      await expect(
        database.getBillingEventStatus({
          provider: 'stripe',
          eventId: `unknown-${id}`
        })
      ).resolves.toBe('failed')
      fake.calls.length = 0
      await sweepLapsedPlans(database)
      expect(fake.calls).toHaveLength(0)
    })

    it('leaves the rest for the next sweep when Stripe hardly answers', async () => {
      const lapsed = [await warnedLapse(), await warnedLapse()]
      const unpaid = await signUpUnpaid()
      const clock = vi.spyOn(performance, 'now')
      let time = 0
      clock.mockImplementation(() => time)
      fake.onCall(() => {
        time += 11_000
      })
      await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
      clock.mockRestore()
      expect(fake.calls).toHaveLength(1)
      const statuses = await Promise.all(
        lapsed.map(async (id) => (await getProfile(id)).deletionStatus ?? null)
      )
      expect(statuses.sort()).toEqual([null, 'scheduled'])
      await expect(
        database.getAccountFromId({ id: unpaid })
      ).resolves.toBeTruthy()
    })

    it('deletes nobody Stripe has a payment of', async () => {
      const [lapsed, unpaid] = [await warnedLapse(), await signUpUnpaid()]
      fake.subscribe(soldTo(lapsed))
      fake.subscribe(soldTo(unpaid))
      await sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
      expect((await getProfile(lapsed)).deletionStatus).toBeFalsy()
      for (const accountId of [lapsed, unpaid]) {
        await expect(getRow(accountId)).resolves.toMatchObject({
          status: 'active'
        })
      }
    })

    it('deletes nobody while Stripe does not answer, and does when it does', async () => {
      const [lapsed, unpaid] = [await warnedLapse(), await signUpUnpaid()]
      fake.failOn('subscriptions/search', 503)
      const sweep = () => sweepLapsedPlans(database, Date.now() + 4 * DAY_MS)
      await sweep()
      expect((await getProfile(lapsed)).deletionStatus).toBeFalsy()
      await expect(
        database.getAccountFromId({ id: unpaid })
      ).resolves.toBeTruthy()

      fake.reset()
      await sweep()
      expect((await getProfile(lapsed)).deletionStatus).toBe('scheduled')
      await expect(
        database.getAccountFromId({ id: unpaid })
      ).resolves.toBeFalsy()
    })
  })
})
