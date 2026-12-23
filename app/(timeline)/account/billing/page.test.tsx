/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'

import { refreshBilling } from '@/lib/client'
import type { BillingSubscription } from '@/lib/database/domains/billing/types'
import { DAY_MS } from '@/lib/services/billing/access'
import {
  getMemberPrice,
  getPlanPrices
} from '@/lib/services/billing/stripe/prices'
import { getPayingActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'

const replace = vi.fn()
const refresh = vi.fn()
vi.mock('@/app/(nosidebar)/getAuthLogoSrc', () => ({
  getAuthLogoSrc: async () => '/logo-nav.png'
}))

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  },
  useRouter: () => ({ replace, refresh, push: vi.fn() })
}))
vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  refreshBilling: vi.fn()
}))

const getBillingSubscription = vi.fn()
vi.mock('@/lib/database', () => ({
  getDatabase: () => ({
    getBillingSubscription,
    getActorsForAccount: async () => [{}]
  })
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: async () => ({ user: { email: 'mira@mail.example' } })
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getPayingActorFromSession: vi.fn()
}))
vi.mock('@/lib/services/billing/stripe/prices', () => ({
  getMemberPrice: vi.fn(),
  getPlanPrices: vi.fn()
}))
vi.mock('@/lib/services/medias/quota', () => ({
  checkQuotaAvailable: async () => ({
    available: true,
    used: 2 * 1024 ** 3,
    limit: 5 * 1024 ** 3
  })
}))

const NOW = Date.UTC(2027, 0, 1, 12)

const hasPlan = (plan: Partial<BillingSubscription> | null) =>
  getBillingSubscription.mockResolvedValue(
    plan && {
      accountId: 'account',
      plan: 'shared',
      status: 'active',
      provider: 'stripe',
      providerCustomerId: 'cus_1',
      providerSubscriptionId: 'sub_1',
      billingInterval: 'year',
      currentPeriodEnd: NOW + 100 * DAY_MS,
      cancelAtPeriodEnd: false,
      lapsedAt: null,
      lapseNotice: null,
      paidPeriods: 1,
      createdAt: NOW,
      updatedAt: NOW,
      ...plan
    }
  )

const renderPage = async (checkout?: string | string[]) =>
  render(await Page({ searchParams: Promise.resolve({ checkout }) }))

describe('Plan & payment page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getPayingActorFromSession).mockResolvedValue({
      id: 'https://paid.example/users/mira',
      username: 'mira',
      domain: 'paid.example',
      account: { id: 'account', createdAt: NOW }
    } as Awaited<ReturnType<typeof getPayingActorFromSession>>)
    vi.mocked(getPlanPrices).mockResolvedValue({
      month: { amount: 100, currency: 'USD' },
      year: { amount: 1200, currency: 'USD' }
    })
    vi.mocked(getMemberPrice).mockResolvedValue({
      amount: 900,
      currency: 'USD'
    })
  })

  it('sends somebody who is signed out to sign in', async () => {
    vi.mocked(getPayingActorFromSession).mockResolvedValue(null)
    await expect(renderPage()).rejects.toThrow('REDIRECT:/auth/signin')
  })

  it('is not there for an account without a plan', async () => {
    hasPlan(null)
    await expect(renderPage()).rejects.toThrow('REDIRECT:/')
  })

  it('asks an account that never paid to pay, and until when', async () => {
    hasPlan({ status: 'pending', providerSubscriptionId: null })
    await renderPage()
    expect(
      screen.getByRole('heading', { name: 'Pay to open your profile' })
    ).toBeInTheDocument()
    expect(screen.getByText('$12 a year')).toBeInTheDocument()
    expect(
      screen.getByText('1 profile, with 5 GB for photos and videos')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Public posts are checked before they go out')
    ).toBeInTheDocument()
    // Unpaid sign-ups are purged after 48 hours.
    expect(screen.getByText(/3 Jan 2027/)).toBeInTheDocument()
    expect(getMemberPrice).not.toHaveBeenCalled()
  })

  it("shows a member their own price, not today's, and what is used", async () => {
    hasPlan({})
    await renderPage()
    expect(getMemberPrice).toHaveBeenCalledWith('sub_1')
    expect(screen.getByText('paid.example, $9 a year')).toBeInTheDocument()
    expect(screen.getByText('2 GB of 5 GB')).toBeInTheDocument()
    expect(screen.getByText('1 of 1')).toBeInTheDocument()
    expect(screen.getByText('16 MB, 40 MB')).toBeInTheDocument()
    expect(refreshBilling).not.toHaveBeenCalled()
  })

  it('looks up the payment of a member who comes back from paying', async () => {
    hasPlan({ status: 'canceled', lapsedAt: Date.now() - 20 * DAY_MS })
    vi.mocked(refreshBilling).mockResolvedValue('full')
    await renderPage('cs_1')
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/account/billing')
    )
    expect(refresh).toHaveBeenCalled()
    // Nothing is charged any more, so there is no price to read.
    expect(getMemberPrice).not.toHaveBeenCalled()
  })

  it('asks Stripe nothing about a plan an admin gave', async () => {
    hasPlan({
      provider: 'manual',
      providerCustomerId: null,
      providerSubscriptionId: null,
      billingInterval: null,
      currentPeriodEnd: null
    })
    await renderPage()
    expect(
      screen.getByText('Nothing to pay. An admin gave you this plan.')
    ).toBeInTheDocument()
    expect(getMemberPrice).not.toHaveBeenCalled()
  })
})
