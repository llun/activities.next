/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { SignUpLink } from '@/lib/components/auth/SignUpLink'

let pathname = '/@ada@example.com/123'
vi.mock('next/navigation', () => ({ usePathname: () => pathname }))

describe('SignUpLink', () => {
  it.each([
    [
      'comes back to the current page',
      '/@ada@example.com/123',
      '/auth/signup?redirectBack=%2F%40ada%40example.com%2F123'
    ],
    ['leaves the home page out', '/', '/auth/signup']
  ])('%s', (_, current, href) => {
    pathname = current
    render(<SignUpLink>Create account</SignUpLink>)

    expect(
      screen.getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', href)
  })
})
