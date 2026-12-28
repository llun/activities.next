/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { SignUpLink } from '@/lib/components/auth/SignUpLink'

let pathname = '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
vi.mock('next/navigation', () => ({ usePathname: () => pathname }))

describe('SignUpLink', () => {
  it.each([
    [
      'comes back to the current page',
      '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab',
      '/auth/signup?redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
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
