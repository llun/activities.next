/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { SignInLink } from '@/lib/components/auth/SignInLink'

let pathname = '/@ada@example.com/123'
vi.mock('next/navigation', () => ({ usePathname: () => pathname }))

describe('SignInLink', () => {
  it('signs in and comes back to the current page', () => {
    render(<SignInLink>Sign in</SignInLink>)

    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin?redirectBack=%2F%40ada%40example.com%2F123'
    )
  })

  it('leaves the home page out', () => {
    pathname = '/'
    render(<SignInLink>Sign in</SignInLink>)

    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin'
    )
  })
})
