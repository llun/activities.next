/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { createBillingCheckout, createBillingPortal } from '@/lib/client'

import { MembershipSection } from './MembershipSection'

vi.mock('@/lib/client', () => ({
  createBillingCheckout: vi.fn(),
  createBillingPortal: vi.fn()
}))

type Props = ComponentProps<typeof MembershipSection>

const END = Date.UTC(2027, 0, 23, 12)

const renderSection = (
  plan: Partial<Props['plan']> = {},
  props: Partial<Props> = {}
) =>
  render(
    <MembershipSection
      serverName="paid.example"
      plan={{
        access: 'full',
        status: 'active',
        provider: 'stripe',
        billingInterval: 'year',
        currentPeriodEnd: END,
        cancelAtPeriodEnd: false,
        lapsedAt: null,
        ...plan
      }}
      price={{ amount: 3600, currency: 'USD' }}
      nextPayment={null}
      hasPaymentPage
      {...props}
    />
  )

describe('MembershipSection', () => {
  beforeEach(() => {
    vi.mocked(createBillingCheckout).mockReset()
    vi.mocked(createBillingPortal).mockReset()
  })

  it('shows what is paid and when the next payment is', () => {
    renderSection()
    expect(screen.getByText('paid.example, $36 a year')).toBeInTheDocument()
    expect(screen.getByText('Paid')).toBeInTheDocument()
    expect(screen.getByText('Next payment')).toBeInTheDocument()
    expect(screen.getByText('23 Jan 2027')).toBeInTheDocument()
  })

  it('says what the next payment is, which can be more than the plan', () => {
    renderSection({}, { nextPayment: { amount: 10800, currency: 'USD' } })
    expect(screen.getByText('paid.example, $36 a year')).toBeInTheDocument()
    expect(screen.getByText('Next payment').parentElement).toHaveTextContent(
      /23 Jan 2027.*\$108/
    )
  })

  it('still says how often it is paid when Stripe does not say how much', () => {
    renderSection({}, { price: null })
    expect(
      screen.getByText('paid.example, paid every year')
    ).toBeInTheDocument()
  })

  it('shows the last day of a plan that was cancelled', () => {
    renderSection({ cancelAtPeriodEnd: true })
    expect(screen.getByText('Ends on')).toBeInTheDocument()
    expect(screen.queryByText('Next payment')).toBeNull()
  })

  it('sends somebody whose payment failed to their card, without a date', () => {
    renderSection({ status: 'past_due' })
    expect(
      screen.getByText('Your last payment did not go through')
    ).toBeInTheDocument()
    expect(screen.getByText('Not paid')).toBeInTheDocument()
    // The period that is not paid yet already ends a year from now.
    expect(screen.queryByText('Next payment')).toBeNull()
  })

  it('offers to pay again once the plan ended, the way it was paid', async () => {
    vi.mocked(createBillingCheckout).mockRejectedValue(new Error('No luck'))
    renderSection({
      access: 'read_only',
      status: 'canceled',
      lapsedAt: END,
      billingInterval: 'month'
    })
    expect(screen.getByText('Ended')).toBeInTheDocument()
    expect(screen.queryByText('Next payment')).toBeNull()
    expect(screen.getByText('Card and invoices')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Pay now' }))
    expect(await screen.findByText('No luck')).toBeInTheDocument()
    expect(createBillingCheckout).toHaveBeenCalledWith('month')
  })

  it("opens Stripe's page of the member", async () => {
    vi.mocked(createBillingPortal).mockRejectedValue(new Error('No page'))
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: "Open Stripe's page" }))
    expect(await screen.findByText('No page')).toBeInTheDocument()
  })

  it('asks nothing of somebody an admin gave the plan', () => {
    renderSection(
      { provider: 'manual', billingInterval: null, currentPeriodEnd: null },
      { price: null, hasPaymentPage: false }
    )
    expect(screen.getByText('paid.example')).toBeInTheDocument()
    expect(screen.getByText('Free')).toBeInTheDocument()
    expect(
      screen.getByText('Nothing to pay. An admin gave you this plan.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
