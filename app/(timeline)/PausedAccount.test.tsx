/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { usePathname } from 'next/navigation'

import { createBillingCheckout } from '@/lib/client'
import type { BillingAccess } from '@/lib/services/billing/access'

import { PausedAccount } from './PausedAccount'

// The card is split out; this is the App Router's `next/dynamic`.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() })
}))
vi.mock('@/lib/client', () => ({ createBillingCheckout: vi.fn() }))
vi.mock('@/lib/components/sign-out/SignOutDialog', () => ({
  SignOutDialog: ({ open }: { open: boolean }) =>
    open ? <div role="alertdialog">Sign out?</div> : null
}))

const renderAt = async (pathname: string, access: BillingAccess = 'frozen') => {
  vi.mocked(usePathname).mockReturnValue(pathname)
  await act(async () => {
    render(
      <PausedAccount
        access={access}
        lapsedAt={Date.UTC(2027, 0, 1, 12)}
        interval="month"
      >
        <p>the page</p>
      </PausedAccount>
    )
    await import('./PausedCard')
  })
}

describe('PausedAccount', () => {
  it.each(['/', '/messages', '/account', '/account/security', '/settings'])(
    'shows only the way back in at %s',
    async (pathname) => {
      await renderAt(pathname)
      expect(screen.queryByText('the page')).toBeNull()
      expect(
        screen.getByRole('heading', { name: 'Your account is paused' })
      ).toBeInTheDocument()
      // Ninety days after the plan ended.
      expect(screen.getByText('1 Apr 2027')).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: /Download your archive/ })
      ).toHaveAttribute('href', '/account/import-export')
      expect(
        screen.getByRole('link', { name: /Move to another account/ })
      ).toHaveAttribute('href', '/settings/moving')
    }
  )

  it.each([
    '/account/billing',
    '/account/import-export',
    '/settings/moving',
    '/terms-of-service',
    '/privacy-policy'
  ])('leaves %s open, with a way back', async (pathname) => {
    await renderAt(pathname)
    expect(screen.getByText('the page')).toBeInTheDocument()
    expect(screen.queryByText('Your account is paused')).toBeNull()
    expect(screen.getByRole('link', { name: /Back/ })).toHaveAttribute(
      'href',
      '/'
    )
  })

  it('names no day once the ninety days are over', async () => {
    await renderAt('/', 'expired')
    expect(screen.getByText('About to be deleted')).toBeInTheDocument()
    expect(screen.queryByText('1 Apr 2027')).toBeNull()
  })

  it('pays the way it was paid before and says when that fails', async () => {
    vi.mocked(createBillingCheckout).mockRejectedValue(new Error('No luck'))
    await renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: 'Pay and continue' }))
    expect(await screen.findByText('No luck')).toBeInTheDocument()
    expect(createBillingCheckout).toHaveBeenCalledWith('month')
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Pay and continue' })
      ).toBeEnabled()
    )
  })

  it('can sign out', async () => {
    await renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})
