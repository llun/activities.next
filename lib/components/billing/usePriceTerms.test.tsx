/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { SignUpForm } from '@/app/(nosidebar)/auth/signup/SignUpForm'
import { PayCard } from '@/app/(timeline)/account/billing/PayCard'
import { LandingAuthPanel } from '@/app/(timeline)/landing/LandingAuthPanel'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() })
}))
vi.mock('./usePriceTerms', () => ({
  usePriceTerms: () => ({
    prices: {
      month: { amount: 400, currency: 'EUR' },
      year: { amount: 4800, currency: 'EUR' }
    },
    suffix: ' plus extras',
    note: ', with extras',
    hints: { month: 'Monthly extras.', year: 'Yearly extras.' },
    field: <p>Which extras?</p>
  })
}))

const prices = {
  month: { amount: 300, currency: 'USD' },
  year: { amount: 3600, currency: 'USD' }
}

// Every page that names a price before it is paid has to go through the hook.
describe("the server's own price terms on the pages", () => {
  // The radio buttons measure themselves.
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('are on the start page', () => {
    const { container } = render(
      <LandingAuthPanel serviceName="Paid" prices={prices} />
    )
    expect(container).toHaveTextContent(
      '€4 a month or €48 a year, with extras.'
    )
  })

  it('are in the sign-up form', () => {
    render(
      <SignUpForm
        domain="paid.example"
        displayName="Paid"
        agreement={null}
        payment={{ prices }}
      />
    )
    expect(screen.getByText('Which extras?')).toBeVisible()
    expect(screen.getByRole('radio', { name: /€48 a year/ })).toBeChecked()
    expect(screen.getByText('Monthly extras.')).toBeVisible()
    expect(screen.getByText('Yearly extras.')).toBeVisible()
    expect(
      screen.getByText(/^You pay €48 plus extras on the next page/)
    ).toBeVisible()
  })

  it.each([
    ['month' as const, '€4 a month', 'Monthly extras.'],
    [null, '€48 a year', 'Yearly extras.']
  ])('are on the pay page (chosen: %s)', (interval, price, hint) => {
    render(
      <PayCard
        logoSrc="/logo.svg"
        handle="@mira@paid.example"
        interval={interval}
        prices={prices}
        included={[]}
        keptUntil={0}
        statementName={null}
        checkoutId={null}
      />
    )
    expect(screen.getByText('Which extras?')).toBeVisible()
    expect(screen.getByText(price)).toBeVisible()
    expect(screen.getByText(hint)).toBeVisible()
  })
})
