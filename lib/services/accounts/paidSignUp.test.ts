import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import type { BillingInterval } from '@/lib/services/billing/plans'
import * as billingSetup from '@/lib/services/billing/setup'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import {
  isEmailAllowedForSignUpDomain,
  resolveSignUpDomain,
  resolveSignUpOpenSafely
} from '@/lib/services/domains/signUpDomain'
import {
  DEFAULT_DAILY_SIGN_UPS,
  getAddressSignUpLimit
} from '@/lib/services/domains/signUpLimit'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'

import { registerAccount } from './registerAccount'

vi.mock('@/lib/services/billing/stripe/prices', () => ({
  getPlanPrices: vi.fn()
}))

const DAY = 24 * 60 * 60 * 1000
const PAID = 'paid.example'
const FREE = 'free.example'

const setup = vi.spyOn(billingSetup, 'getPaidSignUpSetup')
const baseConfig = vi.mocked(getConfig)()

describe('signing up on a domain that sells a plan', () => {
  const testDb = createTestDatabase()
  let database: Database
  let sequence = 0

  const signUp = (host: string, billingInterval?: BillingInterval) => {
    sequence += 1
    return registerAccount({
      database,
      username: `member${sequence}`,
      email: `member${sequence}@mail.example`,
      password: 'password123',
      host,
      billingInterval
    })
  }
  const accountOf = async (result: Awaited<ReturnType<typeof signUp>>) => {
    if (result.type !== 'success') throw new Error(result.type)
    const account = await database.getAccountFromId({ id: result.accountId })
    return {
      accountId: result.accountId,
      approvedAt: account?.approvedAt,
      subscription: await database.getBillingSubscription({
        accountId: result.accountId
      })
    }
  }

  beforeAll(async () => {
    await testDb.prepare()
    await testDb.database.migrate()
    database = testDb.database
  })

  afterAll(async () => {
    vi.mocked(getConfig).mockReturnValue(baseConfig)
    await testDb.destroy()
  })

  beforeEach(async () => {
    vi.mocked(getConfig).mockReturnValue({
      ...baseConfig,
      host: 'social.example',
      trustedHosts: []
    })
    setup.mockResolvedValue({ requirements: [], ready: true })
    vi.mocked(getPlanPrices).mockResolvedValue({
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    })
    await testDb.db.deleteFrom('domains').execute()
    await testDb.db
      .updateTable('accounts')
      .set({ createdAt: new Date(Date.now() - 2 * DAY) })
      .execute()
    for (const [domain, signupPlan] of [
      [PAID, 'shared'],
      [FREE, null]
    ] as const) {
      await database.createServedDomain({
        domain,
        status: 'on',
        signupsOpen: true,
        signupPlan
      })
    }
    invalidateServerSettingsCache(database)
  })

  it('counts who makes an account against their address, on a paid domain only', async () => {
    const checkAddressLimit = vi.fn().mockResolvedValue({ allowed: true })
    const from = (host: string, username: string) =>
      registerAccount({
        database,
        username,
        email: `${username}@mail.example`,
        password: 'password123',
        host,
        checkAddressLimit
      })
    await expect(from(FREE, 'freeone')).resolves.toMatchObject({
      type: 'success'
    })
    expect(checkAddressLimit).not.toHaveBeenCalled()

    await expect(from(PAID, 'paidone')).resolves.toMatchObject({
      type: 'success'
    })
    expect(checkAddressLimit).toHaveBeenCalledExactlyOnceWith({
      domain: PAID,
      limit: getAddressSignUpLimit(DEFAULT_DAILY_SIGN_UPS)
    })

    // One that makes no account does not count.
    await expect(from(PAID, 'paidone')).resolves.toMatchObject({
      type: 'validation_failed'
    })
    expect(checkAddressLimit).toHaveBeenCalledTimes(1)

    checkAddressLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60
    })
    await expect(from(PAID, 'paidtwo')).resolves.toEqual({
      type: 'too_many_sign_ups',
      retryAfterSeconds: 60
    })
    await expect(
      database.isUsernameExists({ username: 'paidtwo', domain: PAID })
    ).resolves.toBe(false)
  })

  it.each([
    [1, 3],
    [50, 5],
    [59, 5],
    [500, 50]
  ])('lets one address take of %i sign-ups a day %i', (daily, limit) => {
    expect(getAddressSignUpLimit(daily)).toBe(limit)
  })

  it('leaves the account unapproved, with a plan to pay for', async () => {
    await expect(signUp(PAID).then(accountOf)).resolves.toMatchObject({
      approvedAt: null,
      subscription: {
        plan: 'shared',
        status: 'pending',
        provider: 'stripe',
        paidPeriods: 0,
        providerSubscriptionId: null
      }
    })
  })

  it.each([undefined, 'month', 'year'] as const)(
    'keeps how the person chose to pay (%s)',
    async (interval) => {
      const { subscription } = await signUp(PAID, interval).then(accountOf)
      expect(subscription?.billingInterval).toBe(interval ?? null)
    }
  )

  it('goes to the pay page first, not back to a shared post', async () => {
    const signUpFrom = (host: string) =>
      registerAccount({
        database,
        username: `from-post-${host[0]}`,
        email: `from-post@${host}`,
        password: 'password123',
        host,
        returnPath: '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
      })
    await expect(signUpFrom(PAID)).resolves.toMatchObject({
      type: 'success',
      returnPath: undefined
    })
    await expect(signUpFrom(FREE)).resolves.toMatchObject({
      type: 'success',
      returnPath: '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    })
  })

  it('approves an account on a free domain at once, without a plan', async () => {
    await expect(signUp(FREE, 'year').then(accountOf)).resolves.toMatchObject({
      approvedAt: expect.any(Number),
      subscription: null
    })
  })

  it('refuses a sign-up nobody could pay for, on that domain only', async () => {
    vi.mocked(getPlanPrices).mockResolvedValue(null)
    await expect(signUp(PAID)).resolves.toEqual({ type: 'registration_closed' })
    await expect(signUp(FREE)).resolves.toMatchObject({ type: 'success' })
  })

  it('is purged like any unpaid sign-up', async () => {
    const { accountId } = await signUp(PAID).then(accountOf)
    await expect(
      database.getUnpaidSignUps({ createdBefore: Date.now() + DAY })
    ).resolves.toContain(accountId)
  })

  describe('with a daily limit', () => {
    beforeEach(() =>
      database.updateServedDomain({ domain: PAID, signupDailyLimit: 2 })
    )

    it('closes sign-ups once the day is full, and says why', async () => {
      await signUp(PAID)
      await expect(resolveSignUpDomain(database, PAID)).resolves.toMatchObject({
        open: true,
        full: false,
        dailyLimit: 2
      })
      await signUp(PAID)

      await expect(resolveSignUpDomain(database, PAID)).resolves.toMatchObject({
        open: false,
        full: true
      })
      await expect(resolveSignUpOpenSafely(database, PAID)).resolves.toBe(false)
      await expect(signUp(PAID)).resolves.toEqual({
        type: 'registration_closed'
      })
    })

    it('counts only the last 24 hours and only that domain', async () => {
      await signUp(PAID)
      await testDb.db
        .updateTable('accounts')
        .set({ createdAt: new Date(Date.now() - DAY - 1000) })
        .execute()
      await signUp(FREE)
      await signUp(FREE)
      await signUp(PAID)
      await expect(resolveSignUpDomain(database, PAID)).resolves.toMatchObject({
        open: true
      })
    })

    it('holds when people sign up at the same moment', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => signUp(PAID))
      )
      expect(results.filter(({ type }) => type === 'success')).toHaveLength(2)
      expect(
        results.filter(({ type }) => type === 'registration_closed')
      ).toHaveLength(4)
    })

    it('still lets somebody who signed up correct the address', async () => {
      await signUp(PAID)
      await signUp(PAID)
      await expect(
        isEmailAllowedForSignUpDomain(database, 'new@mail.example', PAID)
      ).resolves.toBe(true)
    })
  })

  it('takes the default number until an admin sets one, and no limit on a free domain', async () => {
    await expect(resolveSignUpDomain(database, PAID)).resolves.toMatchObject({
      dailyLimit: DEFAULT_DAILY_SIGN_UPS
    })
    await database.updateServedDomain({ domain: FREE, signupDailyLimit: 1 })
    await signUp(FREE)
    await expect(resolveSignUpDomain(database, FREE)).resolves.toMatchObject({
      open: true,
      full: false,
      dailyLimit: null
    })
    await expect(signUp(FREE)).resolves.toMatchObject({ type: 'success' })
  })

  it('stays closed, and not full, until paid hosting is set up', async () => {
    setup.mockResolvedValue({ requirements: [], ready: false })
    await expect(resolveSignUpDomain(database, PAID)).resolves.toMatchObject({
      open: false,
      full: false
    })
    await expect(signUp(PAID)).resolves.toEqual({ type: 'registration_closed' })
  })
})
