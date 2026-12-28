/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { notFound } from 'next/navigation'

import { getProfileData } from '@/app/(timeline)/[actor]/getProfileData'
import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page, { generateMetadata } from './page'

const mockDatabase = {
  getActorSettings: vi.fn().mockResolvedValue(undefined),
  getActorFromUsername: vi.fn().mockResolvedValue(null)
}

const mockVisitedIdentity = vi.hoisted(() =>
  vi.fn(async () => ({
    domain: 'visited.example',
    name: 'Llun',
    isPaid: false
  }))
)

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: mockVisitedIdentity
}))

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: 'llun.social',
    trustedHosts: ['visited.example'],
    mediaStorage: null
  }),
  getBaseURL: () => 'https://llun.social'
}))

// The feed lookup reads the database's actor row, which this suite does not
// mock: no profile here has a feed.
vi.mock('@/app/(timeline)/[actor]/(profile)/profileFeed', () => ({
  getProfileFeedUrl: async () => null,
  getProfileFitnessFeedUrl: async () => null
}))

vi.mock('@/app/(timeline)/[actor]/(profile)/localSignIn', () => ({
  getLocalSignIn: async () => ({ serviceName: 'Llun', signUpOpen: true })
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'visited.example' })
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  usePathname: () => '/@clairenony@pouet.chapril.org'
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/services/federation/domainPolicy', () => ({
  isLocalFederationDomain: vi.fn()
}))

vi.mock('@/app/(timeline)/[actor]/getProfileData', () => ({
  getProfileData: vi.fn()
}))

vi.mock('@/app/(timeline)/[actor]/ActorTimelines', () => ({
  ActorTimelines: () => <div data-testid="actor-timelines" />
}))

vi.mock('@/app/(timeline)/[actor]/ProfileHeaderImage', () => ({
  ProfileHeaderImage: () => <div data-testid="header-image" />
}))

vi.mock('@/app/(timeline)/[actor]/ProfileRelationshipActions', () => ({
  ProfileRelationshipActions: () => <div data-testid="relationship-actions" />
}))

vi.mock('@/lib/services/mastodon/getMastodonFeaturedTag', () => ({
  getMastodonFeaturedTag: vi.fn()
}))

const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)
const mockIsLocalFederationDomain = vi.mocked(isLocalFederationDomain)
const mockGetProfileData = vi.mocked(getProfileData)
const mockNotFound = vi.mocked(notFound)

describe('[actor] page redirects and non-local handles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileData.mockResolvedValue(null)
    mockDatabase.getActorFromUsername.mockResolvedValue(null)
  })

  it('renders ActorRedirectCard for a non-local user when logged out', async () => {
    mockGetServerAuthSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileData.mockResolvedValue(null)

    const element = await Page({
      params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
    })
    render(element)

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'You are leaving llun.social'
      })
    ).toBeInTheDocument()
    expect(
      screen.getByText('If you trust this link, click it to continue.')
    ).toBeInTheDocument()

    const continueLink = screen.getByRole('link', {
      name: /continue to pouet\.chapril\.org/i
    })
    expect(continueLink).toHaveAttribute(
      'href',
      'https://pouet.chapril.org/@clairenony'
    )
    expect(continueLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(mockNotFound).not.toHaveBeenCalled()
  })

  // The redirect card's own heading stays the page's h1, so below md the
  // compact bar only names the page.
  it('names the page "Profile" in the compact bar above the redirect card', async () => {
    const element = await Page({
      params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
    })
    const { container } = render(
      <MobileNavigationProvider>{element}</MobileNavigationProvider>
    )

    const bar = container.querySelector(
      '[data-mobile-compact-header]'
    ) as HTMLElement
    expect(within(bar).getByText('Profile').tagName).toBe('P')
  })

  it('calls notFound for an unknown local user when logged out', async () => {
    mockGetServerAuthSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileData.mockResolvedValue(null)

    await Page({
      params: Promise.resolve({ actor: '@unknown@llun.social' })
    })

    expect(mockNotFound).toHaveBeenCalled()
  })

  // Pins the difference documented on getNonLocalActorRedirectTarget: unlike
  // followers/page.tsx and following/page.tsx (which redirect any visitor),
  // [actor]/(profile)/page.tsx only redirects a LOGGED-OUT visitor. A signed-in visitor
  // to an unresolvable non-local actor still gets notFound, not a redirect
  // card, so they always get a chance to resolve the actor locally first.
  it('calls notFound instead of redirecting for a non-local actor when logged in', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'user@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.social/users/user'
    } as never)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileData.mockResolvedValue(null)

    await Page({
      params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
    })

    expect(mockNotFound).toHaveBeenCalled()
  })

  // A session minted before a moderation action is not a signed-in visitor: the
  // flag gates the signed remote-profile fetch and the actor save, so a
  // suspended actor must take the anonymous path.
  it('treats a suspended session as anonymous for the remote-profile fetch', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'user@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.social/users/user',
      suspendedAt: 1
    } as never)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileData.mockResolvedValue(null)

    await Page({
      params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
    })

    expect(mockGetProfileData).toHaveBeenCalledWith(
      expect.anything(),
      '@clairenony@pouet.chapril.org',
      false,
      expect.objectContaining({ visitedDomain: 'visited.example' })
    )
  })

  it('calls notFound for invalid actor handle parameter', async () => {
    await Page({
      params: Promise.resolve({ actor: 'invalid' })
    })

    expect(mockNotFound).toHaveBeenCalled()
  })

  describe('generateMetadata', () => {
    it('sets canonical link and noindex robots for logged-out non-local actor', async () => {
      mockGetServerAuthSession.mockResolvedValue(null)
      mockIsLocalFederationDomain.mockResolvedValue(false)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
      })

      expect(metadata).toEqual({
        title: '@clairenony@pouet.chapril.org',
        robots: { index: false, follow: false },
        alternates: {
          canonical: 'https://pouet.chapril.org/@clairenony'
        }
      })
    })

    it('sets standard metadata for local actor', async () => {
      mockGetServerAuthSession.mockResolvedValue(null)
      mockIsLocalFederationDomain.mockResolvedValue(true)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@localuser@llun.social' })
      })

      expect(metadata).toEqual({
        title: '@localuser@llun.social'
      })
    })

    describe('fediverse:creator', () => {
      const localActor = (overrides: Record<string, unknown> = {}) => ({
        id: 'https://llun.social/users/localuser',
        username: 'localuser',
        domain: 'llun.social',
        privateKey: 'key',
        account: { id: 'account-1', emailVerified: true },
        ...overrides
      })

      const read = () =>
        generateMetadata({
          params: Promise.resolve({ actor: '@LocalUser@LLUN.social' })
        })

      beforeEach(() => {
        mockIsLocalFederationDomain.mockResolvedValue(true)
      })

      it("credits a local profile with the actor's own handle", async () => {
        mockDatabase.getActorFromUsername.mockResolvedValue(localActor())

        const metadata = await read()
        expect(metadata.title).toBe('@LocalUser@LLUN.social')
        expect(metadata.other).toEqual({
          'fediverse:creator': '@localuser@llun.social'
        })
        expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
          username: 'LocalUser',
          domain: 'llun.social'
        })
      })

      it.each([
        { description: 'suspended', overrides: { suspendedAt: 1 } },
        {
          description: 'unconfirmed',
          overrides: {
            account: { id: 'account-1', verificationCode: 'code' }
          }
        },
        { description: 'deleting', overrides: { deletionStatus: 'deleting' } },
        {
          description: 'moved',
          overrides: { movedTo: 'https://other.example/users/localuser' }
        },
        { description: 'remote', overrides: { account: undefined } }
      ])('has no credit for a $description profile', async ({ overrides }) => {
        mockDatabase.getActorFromUsername.mockResolvedValue(
          localActor(overrides)
        )

        expect((await read()).other).toBeUndefined()
      })
    })

    // Pins the same page.tsx-only !isLoggedIn gate for metadata: a signed-in
    // visitor gets the standard (non-redirect) metadata even for a non-local
    // actor, unlike followers/page.tsx and following/page.tsx.
    it("never indexes a merged profile's Bluesky view, and indexes its other views", async () => {
      mockGetServerAuthSession.mockResolvedValue(null)
      mockIsLocalFederationDomain.mockResolvedValue(true)
      const read = (network?: string) =>
        generateMetadata({
          params: Promise.resolve({ actor: '@localuser@llun.social' }),
          searchParams: Promise.resolve(network ? { network } : {})
        })

      expect(await read('bluesky')).toEqual({
        title: '@localuser@llun.social',
        robots: { index: false, follow: false }
      })
      for (const network of [undefined, 'all', 'activitypub']) {
        expect(await read(network)).toEqual({
          title: '@localuser@llun.social'
        })
      }
    })

    it('sets standard metadata (no redirect) for non-local actor when logged in', async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { email: 'user@llun.social' }
      } as never)
      mockGetActorFromSession.mockResolvedValue({
        id: 'https://llun.social/users/user'
      } as never)
      mockIsLocalFederationDomain.mockResolvedValue(false)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
      })

      expect(metadata).toEqual({
        title: '@clairenony@pouet.chapril.org'
      })
    })

    it('never indexes a Bluesky profile, even for a signed-in viewer', async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { email: 'user@llun.social' }
      } as never)
      mockGetActorFromSession.mockResolvedValue({
        id: 'https://llun.social/users/user'
      } as never)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@river.bsky.social@bsky.app' })
      })

      expect(metadata).toEqual({
        title: '@river.bsky.social@bsky.app',
        robots: { index: false, follow: false }
      })
    })

    it('sends a signed-out visitor of a Bluesky profile to bsky.app', async () => {
      const element = await Page({
        params: Promise.resolve({ actor: '@river.bsky.social@bsky.app' })
      })
      render(element)

      expect(
        screen.getByRole('link', { name: /continue to bsky\.app/i })
      ).toHaveAttribute('href', 'https://bsky.app/profile/river.bsky.social')
    })

    // The same gate applies to metadata: a suspended session is anonymous, so
    // the non-local actor gets the no-index canonical metadata a logged-out
    // visitor gets, not the signed-in standard title.
    it('treats a suspended session as anonymous for metadata', async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { email: 'user@llun.social' }
      } as never)
      mockGetActorFromSession.mockResolvedValue({
        id: 'https://llun.social/users/user',
        suspendedAt: 1
      } as never)
      mockIsLocalFederationDomain.mockResolvedValue(false)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
      })

      expect(metadata).toEqual({
        title: '@clairenony@pouet.chapril.org',
        robots: { index: false, follow: false },
        alternates: { canonical: 'https://pouet.chapril.org/@clairenony' }
      })
    })
  })
})
