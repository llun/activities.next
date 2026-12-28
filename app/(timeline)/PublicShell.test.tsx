/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { onTestFinished } from 'vitest'

import { MobileCompactHeader } from '@/lib/components/layout/mobile-compact-header'
import { MobileNavigationTrigger } from '@/lib/components/layout/mobile-navigation-trigger'
import { getDatabase } from '@/lib/database'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'

import { PublicShell } from './PublicShell'
import type * as PublicTopBarModule from './PublicTopBar'

// PublicTopBar is an async server component, which the shell renders as an
// element; the shell test swaps in a stub and the top bar tests below load the
// real one.
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn(async () => ({
    name: 'Activities.next',
    isPaid: false
  }))
}))

const pathname = vi.hoisted(() => ({ current: '/' }))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => pathname.current
}))

vi.mock('./PublicTopBar', () => ({
  PublicTopBar: () => <header data-testid="public-top-bar" />
}))

const loadPublicTopBar = async () =>
  (await vi.importActual<typeof PublicTopBarModule>('./PublicTopBar'))
    .PublicTopBar

// PublicFooter is an async server component too (it reads the visited
// domain's policies).
vi.mock('./PublicFooter', () => ({
  PublicFooter: () => <footer data-testid="public-footer" />
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://canonical.example'
}))

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: vi.fn()
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => null)
}))

vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn()
}))

const mockSettings = vi.mocked(getResolvedServerSettings)
const mockGetDatabase = vi.mocked(getDatabase)
const mockVisitedDomain = vi.mocked(getVisitedSignUpDomain)

const mockRegistration = (open: boolean) =>
  mockSettings.mockResolvedValue({
    registrations: { open }
  } as Awaited<ReturnType<typeof getResolvedServerSettings>>)

// The redesigned mobile chrome (compact bar, floating profile button, drawer)
// is for signed-in viewers only. Logged out, every width keeps the branded
// top bar with the sign-in CTAs.
describe('PublicTopBar', () => {
  beforeEach(() => {
    vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
      name: 'Activities.next',
      isPaid: false
    } as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)
    mockSettings.mockReset()
    mockVisitedDomain.mockReset()
    mockGetDatabase.mockReturnValue(null)
  })

  it('shows the logo and both CTAs', async () => {
    mockRegistration(true)
    const PublicTopBar = await loadPublicTopBar()
    render(await PublicTopBar())

    const banner = screen.getByRole('banner')
    // The logo is on the canonical origin, so it resolves when the page is
    // served from a CDN alias domain.
    const home = within(banner).getByRole('link', { name: 'Activities home' })
    expect(home.querySelector('img')?.getAttribute('src')).toContain(
      encodeURIComponent('https://canonical.example/logo-nav.png')
    )
    expect(
      within(banner).getByRole('link', { name: 'Sign in' })
    ).toHaveAttribute('href', '/auth/signin')
    expect(
      within(banner).getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', '/auth/signup')
  })

  it("shows the visited domain's own name, cut short before the links", async () => {
    mockRegistration(true)
    vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
      name: 'Field Notes',
      isPaid: false
    } as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)
    const PublicTopBar = await loadPublicTopBar()
    render(await PublicTopBar())

    const home = screen.getByRole('link', { name: 'Field Notes home' })
    expect(home).toHaveClass('min-w-0')
    expect(screen.getByText('Field Notes')).toHaveClass('truncate')
    expect(
      screen.getByRole('link', { name: 'Sign in' }).parentElement
    ).toHaveClass('shrink-0')
    expect(screen.queryByText('Activities')).toBeNull()
  })

  it('comes back to a shared post from both CTAs', async () => {
    pathname.current = '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    onTestFinished(() => {
      pathname.current = '/'
    })
    mockRegistration(true)
    const PublicTopBar = await loadPublicTopBar()
    render(await PublicTopBar())

    const back =
      'redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      `/auth/signin?${back}`
    )
    expect(
      screen.getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', `/auth/signup?${back}`)
  })

  it('hides Create account while registration is closed', async () => {
    mockRegistration(false)
    const PublicTopBar = await loadPublicTopBar()
    render(await PublicTopBar())

    const banner = screen.getByRole('banner')
    expect(
      within(banner).getByRole('link', { name: 'Sign in' })
    ).toBeInTheDocument()
    expect(
      within(banner).queryByRole('link', { name: 'Create account' })
    ).not.toBeInTheDocument()
  })

  it("follows the visited domain's sign-ups when there is a database", async () => {
    // The primary is open, the visited domain is closed: the domain wins.
    mockRegistration(true)
    mockGetDatabase.mockReturnValue(
      {} as unknown as ReturnType<typeof getDatabase>
    )
    mockVisitedDomain.mockResolvedValue({
      open: false
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
    const PublicTopBar = await loadPublicTopBar()
    render(await PublicTopBar())

    const banner = screen.getByRole('banner')
    expect(
      within(banner).queryByRole('link', { name: 'Create account' })
    ).not.toBeInTheDocument()
    expect(mockSettings).not.toHaveBeenCalled()
  })
})

describe('PublicShell', () => {
  it('provides no mobile navigation, so page chrome renders no menu, bar or drawer', () => {
    const { container } = render(
      <PublicShell>
        <MobileCompactHeader title="Post" />
        <MobileNavigationTrigger variant="floating" />
        <p>content</p>
      </PublicShell>
    )

    expect(screen.getByTestId('public-top-bar')).toBeInTheDocument()
    expect(screen.getByText('content')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Open navigation' })
    ).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-mobile-compact-header]')
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renders the footer unless the page opts out of it', () => {
    const { rerender } = render(
      <PublicShell>
        <p>content</p>
      </PublicShell>
    )
    expect(screen.getAllByTestId('public-footer')).toHaveLength(1)

    rerender(
      <PublicShell footer={false}>
        <p>content</p>
      </PublicShell>
    )
    expect(screen.queryByTestId('public-footer')).not.toBeInTheDocument()
  })
})
