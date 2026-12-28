/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'

import { refreshBilling } from '@/lib/client'
import type { BillingSubscription } from '@/lib/database/domains/billing/types'
import { DAY_MS } from '@/lib/services/billing/access'
import { getPriceForMember } from '@/lib/services/billing/priceTerms'
import {
  getMemberCharges,
  getPlanPrices,
  getStoragePrices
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
vi.mock('@/lib/services/billing/priceTerms', async (importOriginal) => {
  const terms =
    await importOriginal<typeof import('@/lib/services/billing/priceTerms')>()
  return { ...terms, getPriceForMember: vi.fn(terms.getPriceForMember) }
})
vi.mock('@/lib/services/billing/stripe/prices', () => ({
  getMemberCharges: vi.fn(),
  getPlanPrices: vi.fn(),
  getStoragePrices: vi.fn()
}))
vi.mock('@/lib/services/medias/quota', () => ({
  checkQuotaAvailable: async () => ({
    available: true,
    used: 2 * 1024 ** 3,
    limit: 4 * 1024 ** 3
  }),
  getQuotaLimit: async () => 4 * 1024 ** 3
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
      extraStorage: 0,
      nextExtraStorage: 0,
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
    vi.stubEnv(
      'ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES',
      `${4 * 1024 ** 3}`
    )
    vi.mocked(getPayingActorFromSession).mockResolvedValue({
      id: 'https://paid.example/users/mira',
      username: 'mira',
      domain: 'paid.example',
      account: { id: 'account', createdAt: NOW }
    } as Awaited<ReturnType<typeof getPayingActorFromSession>>)
    vi.mocked(getPlanPrices).mockResolvedValue({
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    })
    vi.mocked(getStoragePrices).mockResolvedValue(null)
    vi.mocked(getMemberCharges).mockResolvedValue({
      plan: { amount: 900, currency: 'USD' },
      storageStep: null,
      pendingStorage: null
    })
  })

  afterEach(() => vi.unstubAllEnvs())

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
    expect(screen.getByText('$36 a year')).toBeInTheDocument()
    expect(
      screen.getAllByRole('listitem').map((item) => item.textContent)
    ).toEqual([
      '1 profile',
      'Photos and videos up to 4 GB',
      'Public posts are checked before they go out',
      'Cancel any time'
    ])
    // Unpaid sign-ups are purged after 48 hours.
    expect(screen.getByText(/3 Jan 2027/)).toBeInTheDocument()
    expect(getMemberCharges).not.toHaveBeenCalled()
  })

  it("shows a member their own price, not today's, and what is used", async () => {
    hasPlan({})
    await renderPage()
    expect(getMemberCharges).toHaveBeenCalledWith('sub_1')
    expect(screen.getByText('paid.example, $9 a year')).toBeInTheDocument()
    expect(screen.getByText('2 GB of 4 GB')).toBeInTheDocument()
    expect(screen.getByText('1 of 1')).toBeInTheDocument()
    expect(screen.getByText('16 MB, 40 MB')).toBeInTheDocument()
    // Its prices are not set up, so there is no word of extra storage.
    expect(screen.queryByText(/extra storage/i)).not.toBeInTheDocument()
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
    expect(getMemberCharges).not.toHaveBeenCalled()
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
    expect(getMemberCharges).not.toHaveBeenCalled()
  })

  it('sells extra storage once it has prices', async () => {
    vi.mocked(getStoragePrices).mockResolvedValue({
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    })
    hasPlan({})
    await renderPage()
    expect(screen.getByLabelText(/Extra storage/)).toHaveValue('0')
    expect(screen.getByText('$36 a year for every 4 GB')).toBeInTheDocument()
  })

  it("asks the server's own price terms what storage costs a member", async () => {
    const year = { amount: 3600, currency: 'USD' }
    vi.mocked(getStoragePrices).mockResolvedValue({ month: year, year })
    vi.mocked(getPriceForMember).mockReturnValueOnce({
      amount: 4400,
      currency: 'EUR'
    })
    hasPlan({})
    await renderPage()
    expect(screen.getByText('€44 a year for every 4 GB')).toBeInTheDocument()
    expect(getPriceForMember).toHaveBeenCalledWith(year, {
      amount: 900,
      currency: 'USD'
    })
  })

  it('names no next payment in two currencies', async () => {
    vi.mocked(getMemberCharges).mockResolvedValue({
      plan: { amount: 900, currency: 'USD' },
      storageStep: { amount: 1000, currency: 'EUR' },
      pendingStorage: null
    })
    hasPlan({ extraStorage: 1, nextExtraStorage: 1 })
    await renderPage()
    expect(
      screen.getByText('Next payment').parentElement
    ).not.toHaveTextContent(/[$€]/)
  })

  it("goes by the member's own price for storage, and adds it up", async () => {
    vi.mocked(getMemberCharges).mockResolvedValue({
      plan: { amount: 900, currency: 'USD' },
      storageStep: { amount: 1000, currency: 'USD' },
      pendingStorage: null
    })
    hasPlan({ extraStorage: 3, nextExtraStorage: 2 })
    await renderPage()
    expect(screen.getByText('$10 a year for every 4 GB')).toBeInTheDocument()
    expect(screen.getByText('Next payment').parentElement).toHaveTextContent(
      '$29'
    )
  })

  it('names no price that may not be the one the member pays', async () => {
    vi.mocked(getStoragePrices).mockResolvedValue({
      month: { amount: 600, currency: 'USD' },
      year: { amount: 7200, currency: 'USD' }
    })
    vi.mocked(getMemberCharges).mockResolvedValue(null)
    hasPlan({ extraStorage: 1, nextExtraStorage: 1 })
    await renderPage()
    expect(screen.getByText('In steps of 4 GB')).toBeInTheDocument()
  })

  it('only takes less from a member once storage is not sold any more', async () => {
    hasPlan({ extraStorage: 1, nextExtraStorage: 1 })
    await renderPage()
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('offers no storage to a member whose plan ends', async () => {
    vi.mocked(getStoragePrices).mockResolvedValue({
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    })
    hasPlan({ cancelAtPeriodEnd: true, extraStorage: 1, nextExtraStorage: 1 })
    await renderPage()
    expect(screen.queryByLabelText(/Extra storage/)).not.toBeInTheDocument()
  })
})
