/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { createBillingCheckout, refreshBilling } from '@/lib/client'

import { PayCard } from './PayCard'

const replace = vi.fn()
const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() })
}))
vi.mock('@/lib/client', () => ({
  createBillingCheckout: vi.fn(),
  refreshBilling: vi.fn()
}))
vi.mock('@/lib/components/sign-out/SignOutDialog', () => ({
  SignOutDialog: ({ open }: { open: boolean }) =>
    open ? <div role="alertdialog">Sign out?</div> : null
}))

const renderCard = (props: Partial<ComponentProps<typeof PayCard>> = {}) =>
  render(
    <PayCard
      logoSrc="/logo-nav.png"
      handle="@mira@paid.example"
      interval="month"
      prices={{
        month: { amount: 100, currency: 'USD' },
        year: { amount: 1200, currency: 'USD' }
      }}
      included={['1 profile, with 5 GB for photos and videos']}
      keptUntil={Date.UTC(2027, 0, 3, 12)}
      statementName={null}
      checkoutId={null}
      {...props}
    />
  )

describe('PayCard', () => {
  const assign = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('location', { href: 'https://paid.example/', assign })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('names what was chosen at sign-up and goes to pay that', async () => {
    vi.mocked(createBillingCheckout).mockResolvedValue('https://pay.example/1')
    renderCard()
    expect(screen.getByText('$1 a month')).toBeInTheDocument()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByText('@mira@paid.example')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://pay.example/1')
    )
    expect(createBillingCheckout).toHaveBeenCalledWith('month')
    // Still on its way there: a second press must not ask again.
    expect(screen.getByRole('button', { name: 'Opening…' })).toBeDisabled()
  })

  it('works again for somebody who comes back without paying', async () => {
    vi.mocked(createBillingCheckout).mockResolvedValue('https://pay.example/1')
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    await waitFor(() => expect(assign).toHaveBeenCalled())
    fireEvent(window, new Event('pageshow'))
    expect(
      screen.getByRole('button', { name: 'Continue to payment' })
    ).toBeEnabled()
  })

  it('asks when the sign-up did not, with a year chosen', async () => {
    vi.mocked(createBillingCheckout).mockRejectedValue(new Error('No luck'))
    renderCard({ interval: null })
    expect(screen.getByRole('radio', { name: /\$12 a year/ })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: /\$1 a month/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    expect(await screen.findByText('No luck')).toBeInTheDocument()
    expect(createBillingCheckout).toHaveBeenCalledWith('month')
  })

  it("names another bank statement only when it is not the server's", () => {
    const { unmount } = renderCard()
    expect(screen.queryByText(/statement/)).toBeNull()
    unmount()
    renderCard({ statementName: 'LINK.COM' })
    expect(
      screen.getByText(/Your statement will say LINK\.COM\./)
    ).toBeInTheDocument()
  })

  it('opens the profile once the payment is there', async () => {
    vi.mocked(refreshBilling).mockResolvedValue('full')
    renderCard({ checkoutId: 'cs_1' })
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
    expect(refreshBilling).toHaveBeenCalledTimes(1)
    expect(refreshBilling).toHaveBeenCalledWith('cs_1')
  })

  it('says a payment is on its way, and can ask again', async () => {
    vi.mocked(refreshBilling).mockResolvedValueOnce('unpaid')
    renderCard({ checkoutId: 'cs_1' })
    expect(
      await screen.findByText('Your payment is not here yet')
    ).toBeInTheDocument()
    vi.mocked(refreshBilling).mockResolvedValueOnce('full')
    fireEvent.click(screen.getByRole('button', { name: /again|retry/i }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
  })

  it('does not call a failed check a failed payment', async () => {
    vi.mocked(refreshBilling).mockRejectedValue(new Error('offline'))
    renderCard({ checkoutId: 'cs_1' })
    expect(
      await screen.findByText("Couldn't check your payment")
    ).toBeInTheDocument()
    expect(
      screen.getByText('If you paid, there is no need to pay again.')
    ).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
  })

  it('can sign out', () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})
