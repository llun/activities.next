/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { notFound } from 'next/navigation'

import {
  getProfileData,
  getProfileIdentity
} from '@/app/(timeline)/[actor]/getProfileData'
import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { FollowListPage, generateFollowListMetadata } from './FollowListPage'

const mockDatabase = {
  getFollowers: vi.fn(),
  getFollowing: vi.fn(),
  getActorSettings: vi.fn(),
  getActorsFromIds: vi.fn(),
  getActorFromId: vi.fn(),
  // No merge row: the profile has one network.
  getBlueskyOwnerActorId: vi.fn()
}

const mockVisitedIdentity = vi.hoisted(() =>
  vi.fn(async () => ({ domain: 'visited.example', isPaid: false }))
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

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'visited.example' })
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  usePathname: () => '/@someone@llun.social/followers'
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
  getProfileData: vi.fn(),
  getProfileIdentity: vi.fn()
}))

vi.mock('@/app/(timeline)/[actor]/FollowList', () => ({
  FollowList: ({
    emptyMessage,
    users
  }: {
    emptyMessage?: string
    users?: { id: string; username: string }[]
  }) => (
    <div data-testid="follow-list" data-empty-message={emptyMessage}>
      {users?.map((u) => (
        <span key={u.id} data-testid={`user-${u.id}`}>
          {u.username}
        </span>
      ))}
    </div>
  )
}))

vi.mock('@/app/(timeline)/[actor]/getFollowListBlockedActorIds', () => ({
  getFollowListBlockedActorIds: vi.fn().mockResolvedValue([])
}))

const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)
const mockIsLocalFederationDomain = vi.mocked(isLocalFederationDomain)
const mockGetProfileIdentity = vi.mocked(getProfileIdentity)
const mockGetProfileData = vi.mocked(getProfileData)
const mockNotFound = vi.mocked(notFound)

describe('FollowListPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileIdentity.mockResolvedValue(null)
  })

  describe('redirect handling', () => {
    it('renders ActorRedirectCard for non-local actor on followers direction', async () => {
      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' }),
        direction: 'followers'
      })
      const { container } = render(
        <MobileNavigationProvider>{element}</MobileNavigationProvider>
      )

      // The card keeps its own heading, so the mobile bar must name the page.
      expect(
        container.querySelector('[data-mobile-compact-header]')
      ).toHaveTextContent('Followers')

      expect(
        screen.getByRole('heading', {
          level: 1,
          name: 'You are leaving llun.social'
        })
      ).toBeInTheDocument()

      const link = screen.getByRole('link', {
        name: /continue to pouet\.chapril\.org/i
      })
      expect(link).toHaveAttribute(
        'href',
        'https://pouet.chapril.org/@clairenony/followers'
      )
      // The redirect is decided before any profile is loaded.
      expect(mockGetProfileIdentity).not.toHaveBeenCalled()
      expect(mockGetProfileData).not.toHaveBeenCalled()
    })

    it('names the paid domain being left, not the server', async () => {
      mockVisitedIdentity.mockResolvedValueOnce({
        domain: 'visited.example',
        isPaid: true
      })
      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' }),
        direction: 'followers'
      })
      render(<MobileNavigationProvider>{element}</MobileNavigationProvider>)

      expect(
        screen.getByRole('heading', { name: 'You are leaving visited.example' })
      ).toBeInTheDocument()
    })

    it('renders ActorRedirectCard for non-local actor on following direction', async () => {
      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' }),
        direction: 'following'
      })
      const { container } = render(
        <MobileNavigationProvider>{element}</MobileNavigationProvider>
      )

      expect(
        container.querySelector('[data-mobile-compact-header]')
      ).toHaveTextContent('Following')
      expect(
        screen.getByRole('heading', {
          level: 1,
          name: 'You are leaving llun.social'
        })
      ).toBeInTheDocument()

      const link = screen.getByRole('link', {
        name: /continue to pouet\.chapril\.org/i
      })
      expect(link).toHaveAttribute(
        'href',
        'https://pouet.chapril.org/@clairenony/following'
      )
      expect(mockGetProfileIdentity).not.toHaveBeenCalled()
      expect(mockGetProfileData).not.toHaveBeenCalled()
    })
  })

  describe('missing actor / not-found handling', () => {
    it('calls notFound when actor handle format is invalid', async () => {
      await FollowListPage({
        params: Promise.resolve({ actor: 'invalid' }),
        direction: 'followers'
      })
      expect(mockNotFound).toHaveBeenCalled()
    })

    it('calls notFound when profile is not found', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(true)
      mockGetProfileIdentity.mockResolvedValue(null)

      await FollowListPage({
        params: Promise.resolve({ actor: '@someone@llun.social' }),
        direction: 'followers'
      })
      expect(mockNotFound).toHaveBeenCalled()
    })
  })

  describe('profile loading', () => {
    const viewer = { id: 'https://llun.social/users/viewer' }

    it.each(['followers', 'following'] as const)(
      'loads only the profile identity, never the full profile data, on the %s page',
      async (direction) => {
        mockGetServerAuthSession.mockResolvedValue({
          user: { email: 'viewer@llun.social' }
        } as never)
        mockGetActorFromSession.mockResolvedValue(viewer as never)
        mockIsLocalFederationDomain.mockResolvedValue(true)
        mockGetProfileIdentity.mockResolvedValue({
          person: {
            id: 'https://llun.social/users/someone',
            preferredUsername: 'someone'
          } as never,
          followersCount: 3,
          followingCount: 4,
          isInternalAccount: true
        })
        mockDatabase.getFollowers.mockResolvedValue([])
        mockDatabase.getFollowing.mockResolvedValue([])
        mockDatabase.getActorsFromIds.mockResolvedValue([])

        await FollowListPage({
          params: Promise.resolve({ actor: '@someone@llun.social' }),
          direction
        })

        expect(mockGetProfileIdentity).toHaveBeenCalledWith(
          mockDatabase,
          '@someone@llun.social',
          true,
          { currentActor: viewer, visitedDomain: 'visited.example' }
        )
        expect(mockGetProfileData).not.toHaveBeenCalled()
        expect(mockNotFound).not.toHaveBeenCalled()
      }
    )

    // A session minted before a moderation action is not a signed-in visitor:
    // the flag gates the signed remote-profile fetch and the actor save, so a
    // suspended actor must take the anonymous path.
    it('treats a suspended session as anonymous for the remote-profile fetch', async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { email: 'viewer@llun.social' }
      } as never)
      mockGetActorFromSession.mockResolvedValue({
        id: 'https://llun.social/users/viewer',
        suspendedAt: 1
      } as never)
      mockIsLocalFederationDomain.mockResolvedValue(true)
      mockGetProfileIdentity.mockResolvedValue(null)

      await FollowListPage({
        params: Promise.resolve({ actor: '@someone@llun.social' }),
        direction: 'followers'
      })

      expect(mockGetProfileIdentity).toHaveBeenCalledWith(
        mockDatabase,
        '@someone@llun.social',
        false,
        { currentActor: null, visitedDomain: 'visited.example' }
      )
    })
  })

  describe('public and authenticated shell', () => {
    const mockProfile = {
      person: {
        id: 'https://llun.social/users/someone',
        preferredUsername: 'someone',
        name: 'Someone'
      },
      followersCount: 10,
      followingCount: 5
    }

    it('renders unauthenticated shell (no sticky PageHeader) for logged-out visitor', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(true)
      mockGetProfileIdentity.mockResolvedValue(mockProfile as never)
      mockDatabase.getFollowers.mockResolvedValue([])
      mockDatabase.getActorsFromIds.mockResolvedValue([])

      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@someone@llun.social' }),
        direction: 'followers'
      })
      const { container } = render(element)

      expect(container.querySelector('.sticky')).not.toBeInTheDocument()
      expect(
        screen.getByRole('heading', { name: 'Followers' })
      ).toBeInTheDocument()
      expect(screen.getByText('10 accounts')).toBeInTheDocument()
      expect(screen.getByTestId('follow-list')).toHaveAttribute(
        'data-empty-message',
        'No followers yet'
      )
    })

    // Logged out the page sits in PublicShell, which keeps its top bar at
    // every width and provides no mobile navigation: the header is the icon
    // Back beside the title it always was, with no compact bar.
    it('keeps the logged-out header as it always was: icon Back beside the title', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(true)
      mockGetProfileIdentity.mockResolvedValue(mockProfile as never)
      mockDatabase.getFollowers.mockResolvedValue([])
      mockDatabase.getActorsFromIds.mockResolvedValue([])

      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@someone@llun.social' }),
        direction: 'followers'
      })
      const { container } = render(element)

      expect(
        container.querySelector('[data-mobile-compact-header]')
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Open navigation' })
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole('heading', { level: 1, name: 'Followers' })
      ).toBeInTheDocument()

      const back = screen.getByRole('link', { name: 'Back to profile' })
      expect(back).toHaveAttribute('href', '/@someone@llun.social')
      expect(back).toHaveTextContent('')
    })

    // Signed in: visible "Back to profile", named after the person.
    it.each([
      ['Someone', 'Back to profile, Someone'],
      ['', 'Back to profile, @someone@llun.social']
    ])(
      'names the signed-in Back after the profile owner (%j)',
      async (name, accessibleName) => {
        mockGetServerAuthSession.mockResolvedValue({
          user: { email: 'viewer@llun.social' }
        } as never)
        mockGetActorFromSession.mockResolvedValue({
          id: 'https://llun.social/users/viewer'
        } as never)
        mockIsLocalFederationDomain.mockResolvedValue(true)
        mockGetProfileIdentity.mockResolvedValue({
          ...mockProfile,
          person: { ...mockProfile.person, name }
        } as never)
        mockDatabase.getFollowers.mockResolvedValue([])
        mockDatabase.getActorsFromIds.mockResolvedValue([])

        const element = await FollowListPage({
          params: Promise.resolve({ actor: '@someone@llun.social' }),
          direction: 'followers'
        })
        render(<MobileNavigationProvider>{element}</MobileNavigationProvider>)

        const back = screen.getByRole('link', { name: accessibleName })
        expect(back).toHaveAttribute('href', '/@someone@llun.social')
        expect(back).toHaveTextContent(/^Back to profile$/)
      }
    )

    it('renders authenticated PageHeader shell for logged-in user', async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { email: 'viewer@llun.social' }
      } as never)
      mockGetActorFromSession.mockResolvedValue({
        id: 'https://llun.social/users/viewer'
      } as never)
      mockIsLocalFederationDomain.mockResolvedValue(true)
      mockGetProfileIdentity.mockResolvedValue(mockProfile as never)
      mockDatabase.getFollowing.mockResolvedValue([])
      mockDatabase.getActorsFromIds.mockResolvedValue([])

      const element = await FollowListPage({
        params: Promise.resolve({ actor: '@someone@llun.social' }),
        direction: 'following'
      })
      const { container } = render(element)

      expect(container.querySelector('.sticky')).toBeInTheDocument()
      expect(screen.getByText('Following')).toBeInTheDocument()
      expect(screen.getByText('5 accounts')).toBeInTheDocument()
      expect(screen.getByTestId('follow-list')).toHaveAttribute(
        'data-empty-message',
        'Not following anyone yet'
      )
    })
  })

  describe('metadata generation', () => {
    it('sets canonical link and robots for non-local actor', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(false)
      const meta = await generateFollowListMetadata({
        params: Promise.resolve({ actor: '@user@remote.social' }),
        direction: 'followers'
      })
      expect(meta).toEqual({
        title: '@user@remote.social Followers',
        robots: { index: false, follow: false },
        alternates: {
          canonical: 'https://remote.social/@user/followers'
        }
      })
    })

    it('sets standard title for local actor', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(true)
      const meta = await generateFollowListMetadata({
        params: Promise.resolve({ actor: '@user@llun.social' }),
        direction: 'following'
      })
      expect(meta).toEqual({
        title: '@user@llun.social Following'
      })
    })

    it.each(['followers', 'following'] as const)(
      "never indexes a profile's Bluesky %s list, and indexes its others",
      async (direction) => {
        mockIsLocalFederationDomain.mockResolvedValue(true)
        const read = (network?: string) =>
          generateFollowListMetadata({
            params: Promise.resolve({ actor: '@user@llun.social' }),
            searchParams: Promise.resolve(network ? { network } : {}),
            direction
          })
        expect((await read('bluesky')).robots).toEqual({
          index: false,
          follow: false
        })
        for (const network of [undefined, 'activitypub']) {
          expect((await read(network)).robots).toBeUndefined()
        }
      }
    )
  })
})
