/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { getServerAuthSession } from '@/lib/services/auth/getSession'

import CheckEmailPage from './page'

vi.mock('@/app/(nosidebar)/getAuthLogoSrc', () => ({
  getAuthLogoSrc: async () => '/logo-nav.png'
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }
}))

const POST_PATH = '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
const BACK = `redirectBack=${encodeURIComponent(POST_PATH)}`

describe('the check-email page', () => {
  const show = async (redirectBack?: string) =>
    render(
      await CheckEmailPage({ searchParams: Promise.resolve({ redirectBack }) })
    )

  beforeEach(() => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
  })

  it('keeps the page to come back to, but not for a new email', async () => {
    await show(POST_PATH)
    expect(
      screen.getByRole('link', { name: 'Back to sign in' })
    ).toHaveAttribute('href', `/auth/signin?${BACK}`)
    expect(screen.getByRole('link', { name: 'Send it again' })).toHaveAttribute(
      'href',
      '/auth/confirmation/new'
    )
  })

  it.each([undefined, '//evil.example', '/auth/signin'])(
    'has the plain link for %j',
    async (redirectBack) => {
      await show(redirectBack)
      expect(
        screen.getByRole('link', { name: 'Back to sign in' })
      ).toHaveAttribute('href', '/auth/signin')
    }
  )

  it('sends a signed-in visitor on through the sign-in page', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'ana@example.com' }
    } as Awaited<ReturnType<typeof getServerAuthSession>>)
    await expect(show(POST_PATH)).rejects.toThrow(
      `REDIRECT:/auth/signin?${BACK}`
    )
    await expect(show()).rejects.toThrow(/REDIRECT:\/$/)
  })
})
