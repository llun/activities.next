/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import type { BillingAccess } from '@/lib/services/billing/access'

import { PlanLapsedNotice } from './PlanLapsedNotice'

const LAPSED_AT = Date.UTC(2027, 0, 1, 12)

describe('PlanLapsedNotice', () => {
  // Read-only from day 14, deleted on day 90.
  it.each<[BillingAccess, RegExp]>([
    ['grace', /post as usual until 15 Jan 2027.*on 1 Apr 2027 it is deleted/],
    ['read_only', /is read-only: .*On 1 Apr 2027 it is deleted/],
    ['frozen', /is paused until you pay again\. On 1 Apr 2027/],
    ['expired', /is about to be deleted\. Pay now to keep it/]
  ])('says what %s means and what comes next', (access, text) => {
    render(<PlanLapsedNotice access={access} lapsedAt={LAPSED_AT} />)
    const alert = screen
      .getByText(/Your plan ended on/)
      .closest('[data-slot="alert"]')
    expect(alert).toHaveTextContent('Your plan ended on 1 Jan 2027')
    expect(alert).toHaveTextContent(text)
    expect(screen.getByRole('link', { name: 'Pay now' })).toHaveAttribute(
      'href',
      '/account/billing'
    )
  })
})
