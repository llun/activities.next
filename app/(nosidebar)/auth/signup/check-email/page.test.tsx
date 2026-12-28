/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import ResendPage from '@/app/(nosidebar)/auth/confirmation/new/page'
import { getServerAuthSession } from '@/lib/services/auth/getSession'

import CheckEmailPage from './page'

vi.mock('@/app/(nosidebar)/getAuthLogoSrc', () => ({
  getAuthLogoSrc: async () => '/logo-nav.png'
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('@/lib/client', () => ({ requestConfirmationEmail: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }
}))

const POST_PATH = '/@ada@example.com/123'
const BACK = `redirectBack=${encodeURIComponent(POST_PATH)}`

const pages = [
  ['the check-email page', CheckEmailPage, 'Back to sign in'],
  ['the resend page', ResendPage, 'Sign in']
] as const

describe.each(pages)('%s', (_, Page, signIn) => {
  const show = async (redirectBack?: string) =>
    render(await Page({ searchParams: Promise.resolve({ redirectBack }) }))

  beforeEach(() => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
  })

  it('keeps the page to come back to', async () => {
    await show(POST_PATH)
    expect(screen.getByRole('link', { name: signIn })).toHaveAttribute(
      'href',
      `/auth/signin?${BACK}`
    )
  })

  it.each([undefined, '//evil.example', '/auth/signin'])(
    'has the plain links for %j',
    async (redirectBack) => {
      await show(redirectBack)
      expect(screen.getByRole('link', { name: signIn })).toHaveAttribute(
        'href',
        '/auth/signin'
      )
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

it('the check-email page passes the path to the resend page', async () => {
  vi.mocked(getServerAuthSession).mockResolvedValue(null)
  render(
    await CheckEmailPage({
      searchParams: Promise.resolve({ redirectBack: POST_PATH })
    })
  )
  expect(screen.getByRole('link', { name: 'Send it again' })).toHaveAttribute(
    'href',
    `/auth/confirmation/new?${BACK}`
  )
})
