/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

import { getProfileData } from '@/app/(timeline)/[actor]/getProfileData'
import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { getMastodonFeaturedTag } from '@/lib/services/mastodon/getMastodonFeaturedTag'
import { Actor } from '@/lib/types/activitypub'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page, { generateMetadata } from './page'

const mockDatabase = {
  getFeaturedTags: vi.fn().mockResolvedValue([]),
  getActorSettings: vi.fn().mockResolvedValue(undefined),
  getActorsForAccount: vi.fn().mockResolvedValue([]),
  getActorFromId: vi.fn(),
  getActorMigrations: vi.fn().mockResolvedValue([])
}

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: 'llun.social',
    mediaStorage: null
  }),
  getBaseURL: () => 'https://llun.social'
}))

const mockGetProfileFeedUrl = vi.hoisted(() =>
  vi.fn<(username: string, domain: string) => Promise<string | null>>()
)
const mockGetProfileFitnessFeedUrl = vi.hoisted(() =>
  vi.fn<(username: string, domain: string) => Promise<string | null>>()
)

// The feed lookup reads the database's actor row; these suites mock only
// what the page itself reads, so it answers null unless a case sets it.
vi.mock('@/app/(timeline)/[actor]/(profile)/profileFeed', () => ({
  getProfileFeedUrl: mockGetProfileFeedUrl,
  getProfileFitnessFeedUrl: mockGetProfileFitnessFeedUrl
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
  usePathname: () => '/@bob@mastodon.social'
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

const mockActorTimelines = vi.fn()
vi.mock('@/app/(timeline)/[actor]/ActorTimelines', () => ({
  ActorTimelines: (props: unknown) => {
    mockActorTimelines(props)
    return <div data-testid="actor-timelines" />
  }
}))

// Radix draws the <img> only once the picture has loaded, which jsdom never
// does; draw it at once so its alt text can be read.
vi.mock('@/lib/components/ui/avatar', () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AvatarImage: (props: { src?: string; alt?: string }) =>
    props.src ? <img data-testid="avatar-image" {...props} /> : null,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  )
}))

vi.mock('@/app/(timeline)/[actor]/ProfileHeaderImage', () => ({
  ProfileHeaderImage: () => <div data-testid="header-image" />
}))

const mockRelationshipActionsProps = vi.fn()
vi.mock('@/app/(timeline)/[actor]/ProfileRelationshipActions', () => ({
  ProfileRelationshipActions: (props: { feedUrl?: string | null }) => {
    mockRelationshipActionsProps(props)
    return (
      <div data-testid="relationship-actions" data-feed-url={props.feedUrl} />
    )
  }
}))

vi.mock('@/lib/services/accounts/relationship', () => ({
  getRelationship: vi.fn().mockResolvedValue(null)
}))

vi.mock('@/lib/types/domain/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/types/domain/actor')>()),
  getActorProfile: (actor: unknown) => actor
}))

vi.mock('@/app/(timeline)/[actor]/EditOwnedProfileButton', () => ({
  EditOwnedProfileButton: (props: {
    actorId: string
    handle: string
    trailingAction?: ReactNode
  }) => (
    <div data-testid="edit-owned-row">
      <button data-testid="edit-owned" data-actor-id={props.actorId}>
        {props.handle}
      </button>
      {props.trailingAction}
    </div>
  )
}))

vi.mock('@/lib/services/mastodon/getMastodonFeaturedTag', () => ({
  getMastodonFeaturedTag: vi.fn()
}))

const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)
const mockIsLocalFederationDomain = vi.mocked(isLocalFederationDomain)
const mockGetProfileData = vi.mocked(getProfileData)

describe('[actor] page header handle link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
  })

  it('renders handle as a link opening in a new tab for a remote user with string url', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://pouet.chapril.org/users/clairenony',
        type: 'Person',
        preferredUsername: 'clairenony',
        name: 'Claire Nony',
        summary: 'Hello world',
        url: 'https://pouet.chapril.org/@clairenony'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 5,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 10,
      followersCount: 20,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@clairenony@pouet.chapril.org' })
    })
    render(element)

    const link = screen.getByRole('link', {
      name: '@clairenony@pouet.chapril.org'
    })
    expect(link).toBeInTheDocument()
    expect(link).toHaveAttribute(
      'href',
      'https://pouet.chapril.org/@clairenony'
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveAttribute('title', 'Open profile page')
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ isInternalAccount: false })
    )
    // A remote account's report can go to its own server too.
    expect(mockRelationshipActionsProps).toHaveBeenCalledWith(
      expect.objectContaining({ reportForwardDomain: 'pouet.chapril.org' })
    )
  })

  it('renders handle link for remote user with object url', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://mastodon.social/users/bob',
        type: 'Person',
        preferredUsername: 'bob',
        name: 'Bob',
        summary: '',
        url: { type: 'Link', href: 'https://mastodon.social/@bob' }
      } as unknown as Actor,
      statuses: [],
      statusesCount: 1,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 2,
      followersCount: 3,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@bob@mastodon.social' })
    })
    render(element)

    const link = screen.getByRole('link', { name: '@bob@mastodon.social' })
    expect(link).toHaveAttribute('href', 'https://mastodon.social/@bob')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('falls back to person.id when person.url is missing', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://remote.example/users/alice',
        type: 'Person',
        preferredUsername: 'alice',
        name: 'Alice',
        summary: ''
      } as unknown as Actor,
      statuses: [],
      statusesCount: 0,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 0,
      followersCount: 0,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@alice@remote.example' })
    })
    render(element)

    const link = screen.getByRole('link', { name: '@alice@remote.example' })
    expect(link).toHaveAttribute('href', 'https://remote.example/users/alice')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('renders handle as a link opening in a new tab for a local user', async () => {
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://llun.social/users/localuser',
        type: 'Person',
        preferredUsername: 'localuser',
        name: 'Local User',
        summary: 'Local bio',
        url: 'https://llun.social/@localuser'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 12,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 3,
      followersCount: 4,
      isInternalAccount: true,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@localuser@llun.social' })
    })
    render(element)

    const link = screen.getByRole('link', { name: '@localuser@llun.social' })
    expect(link).toBeInTheDocument()
    expect(link).toHaveAttribute('href', 'https://llun.social/@localuser')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ isInternalAccount: true })
    )
    expect(mockRelationshipActionsProps).toHaveBeenCalledWith(
      expect.objectContaining({ reportForwardDomain: undefined })
    )
  })

  it('qualifies the handle with the domain the profile was resolved under, not the actor id host', async () => {
    // A multi-domain instance (or a remote actor whose WebFinger domain is not
    // its actor id's host) is addressed as @user@<url domain>; building the
    // handle from `person.id` would print `social.example.org` here.
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://social.example.org/users/anna',
        type: 'Person',
        preferredUsername: 'anna',
        name: 'Anna Nowak',
        summary: '',
        url: 'https://social.example.org/@anna'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 1,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 0,
      followersCount: 0,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@anna@example.com' })
    })
    render(element)

    const link = screen.getByRole('link', { name: '@anna@example.com' })
    expect(link).toHaveTextContent('@anna@example.com')
    expect(screen.queryByText('@anna@social.example.org')).toBeNull()
  })

  it.each([
    { version: '4.3.0', text: 'On Mastodon', counts: 5 },
    { version: null, text: 'On Mastodon', counts: 5 },
    { version: '4.3.0', text: 'On Mastodon', counts: null }
  ])(
    'renders software name $text on the profile (version $version, counts $counts)',
    async ({ version, text, counts }) => {
      mockGetProfileData.mockResolvedValue({
        person: {
          id: 'https://mastodon.social/users/bob',
          type: 'Person',
          preferredUsername: 'bob',
          name: 'Bob',
          summary: '',
          url: 'https://mastodon.social/@bob'
        } as unknown as Actor,
        statuses: [],
        statusesCount: counts === null ? null : 10,
        statusPagination: { nextPageUrl: null, prevPageUrl: null },
        attachments: [],
        followingCount: counts,
        followersCount: counts === null ? null : 15,
        isInternalAccount: false,
        profileFields: [],
        hasFitnessData: false,
        gallerySubviews: [],
        isPixelfed: false,
        serverSoftware: {
          name: 'mastodon',
          version
        }
      })

      const element = await Page({
        params: Promise.resolve({ actor: '@bob@mastodon.social' })
      })
      render(element)

      const softwareElement = screen.getByText(text)
      expect(softwareElement).toBeInTheDocument()
      const icon = softwareElement.closest('div')?.querySelector('svg')
      expect(icon).toBeInTheDocument()
      expect(icon).toHaveAttribute('aria-hidden', 'true')
    }
  )

  it('omits software container when serverSoftware is null', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://mastodon.social/users/bob',
        type: 'Person',
        preferredUsername: 'bob',
        name: 'Bob',
        summary: '',
        url: 'https://mastodon.social/@bob'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 10,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 5,
      followersCount: 15,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false,
      serverSoftware: null
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@bob@mastodon.social' })
    })
    render(element)

    // The handle itself contains `mastodon.social`; the software line is the
    // whole text `On Mastodon`.
    expect(screen.queryByText(/^on mastodon$/i)).not.toBeInTheDocument()
  })

  it('prints no software line for an account hosted here', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://llun.test/users/ride',
        type: 'Person',
        preferredUsername: 'ride',
        name: 'Ride',
        summary: '',
        url: 'https://llun.test/@ride'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 10,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 5,
      followersCount: 15,
      isInternalAccount: true,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false,
      serverSoftware: { name: 'activities.next', version: '1.200.0' }
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@ride@llun.test' })
    })
    render(element)

    expect(screen.queryByText(/activities\.next/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/^On /)).not.toBeInTheDocument()
  })

  it('renders the floating menu button, and no logo bar, under MobileNavigationProvider', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://mastodon.social/users/bob',
        type: 'Person',
        preferredUsername: 'bob',
        name: 'Bob',
        summary: '',
        url: 'https://mastodon.social/@bob'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 10,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 5,
      followersCount: 15,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false,
      serverSoftware: null
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@bob@mastodon.social' })
    })
    const { container } = render(
      <MobileNavigationProvider>{element}</MobileNavigationProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Open navigation' })
    expect(trigger).toHaveAttribute('data-floating-nav-trigger')
    // No title bar of any kind on the profile: no logo, no compact header.
    expect(
      screen.queryByRole('link', { name: 'Activities home' })
    ).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-mobile-compact-header]')
    ).not.toBeInTheDocument()
  })

  // Logged out the profile lives in PublicShell, which provides no mobile
  // navigation: the top bar stays at every width, so there is no floating
  // button.
  it('renders no menu button without the signed-in provider', async () => {
    mockGetProfileData.mockResolvedValue({
      person: {
        id: 'https://mastodon.social/users/bob',
        type: 'Person',
        preferredUsername: 'bob',
        name: 'Bob',
        summary: '',
        url: 'https://mastodon.social/@bob'
      } as unknown as Actor,
      statuses: [],
      statusesCount: 10,
      statusPagination: { nextPageUrl: null, prevPageUrl: null },
      attachments: [],
      followingCount: 5,
      followersCount: 15,
      isInternalAccount: false,
      profileFields: [],
      hasFitnessData: false,
      gallerySubviews: [],
      isPixelfed: false,
      serverSoftware: null
    })

    const element = await Page({
      params: Promise.resolve({ actor: '@bob@mastodon.social' })
    })
    render(element)

    expect(
      screen.queryByRole('button', { name: 'Open navigation' })
    ).not.toBeInTheDocument()
  })
})

describe('[actor] page profile links', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
  })

  const profileData = (
    attachment?: unknown[],
    profileFields: {
      name: string
      value: string
      verifiedAt?: string | null
    }[] = (
      (attachment ?? []) as { type: string; name?: string; value?: string }[]
    )
      .filter((item) => item.type === 'PropertyValue')
      .map((item) => ({ name: item.name ?? '', value: item.value ?? '' }))
  ) => ({
    profileFields,
    person: {
      id: 'https://remote.example/users/alice',
      type: 'Person',
      preferredUsername: 'alice',
      name: 'Alice',
      summary: 'Bio text',
      ...(attachment ? { attachment } : null)
    } as unknown as Actor,
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount: false,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  it('shows the actor PropertyValue attachments after the bio', async () => {
    mockGetProfileData.mockResolvedValue(
      profileData([
        { type: 'PropertyValue', name: 'Pronouns', value: 'they/them' },
        { type: 'Image', url: 'https://remote.example/not-a-field.png' }
      ])
    )

    render(
      await Page({
        params: Promise.resolve({ actor: '@alice@remote.example' })
      })
    )

    const block = document.querySelector('[data-slot="profile-fields"]')
    const term = screen.getByText('Pronouns')
    expect(block).toContainElement(term)
    expect(block?.querySelectorAll('li')).toHaveLength(1)
    expect(block).toHaveTextContent('they/them')
    expect(
      screen.getByText('Bio text').compareDocumentPosition(term) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('passes the verification from the page data into the block', async () => {
    mockGetProfileData.mockResolvedValue(
      profileData(undefined, [
        {
          name: 'Web',
          value: 'https://remote.example',
          verifiedAt: '2026-03-04T10:00:00.000Z'
        },
        { name: 'Pronouns', value: 'they/them', verifiedAt: null }
      ])
    )

    render(
      await Page({
        params: Promise.resolve({ actor: '@alice@remote.example' })
      })
    )

    const block = document.querySelector('[data-slot="profile-fields"]')
    expect(block?.querySelectorAll('[aria-label="Verified"]')).toHaveLength(1)
    expect(
      screen.getByText('https://remote.example').closest('li')
    ).toContainElement(block!.querySelector('[aria-label="Verified"]'))
  })

  it('shows no links block when the actor has none', async () => {
    mockGetProfileData.mockResolvedValue(profileData())

    render(
      await Page({
        params: Promise.resolve({ actor: '@alice@remote.example' })
      })
    )

    expect(
      document.querySelector('[data-slot="profile-fields"]')
    ).not.toBeInTheDocument()
  })
})

describe('[actor] page edit profile entry points', () => {
  const localPerson = (id: string, username: string) =>
    ({
      id,
      type: 'Person',
      preferredUsername: username,
      name: username,
      summary: ''
    }) as unknown as Actor

  const profile = (person: Actor, isInternalAccount: boolean) => ({
    person,
    profileFields: [],
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  const active = {
    id: 'https://llun.social/users/main',
    account: { id: 'account-1' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(active as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockDatabase.getActorsForAccount.mockResolvedValue([])
  })

  const renderPage = async (handle: string) =>
    render(await Page({ params: Promise.resolve({ actor: handle }) }))

  it('links the own profile Edit profile button to /settings/profile', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(localPerson(active.id, 'main'), true)
    )

    await renderPage('@main@llun.social')

    expect(screen.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile'
    )
    expect(mockDatabase.getActorsForAccount).not.toHaveBeenCalled()
  })

  it('shows the owned-profile button for another actor of the account', async () => {
    const other = localPerson('https://llun.social/users/side', 'side')
    mockGetProfileData.mockResolvedValue(profile(other, true))
    mockDatabase.getActorsForAccount.mockResolvedValue([
      { id: active.id },
      { id: other.id }
    ])

    await renderPage('@side@llun.social')

    expect(mockDatabase.getActorsForAccount).toHaveBeenCalledWith({
      accountId: 'account-1'
    })
    const button = screen.getByTestId('edit-owned')
    expect(button).toHaveAttribute('data-actor-id', other.id)
    expect(button).toHaveTextContent('@side@llun.social')
    expect(screen.queryByTestId('relationship-actions')).not.toBeInTheDocument()
  })

  it('keeps the relationship actions for a local actor of another account', async () => {
    const other = localPerson('https://llun.social/users/stranger', 'stranger')
    mockGetProfileData.mockResolvedValue(profile(other, true))
    mockDatabase.getActorsForAccount.mockResolvedValue([{ id: active.id }])

    await renderPage('@stranger@llun.social')

    expect(screen.queryByTestId('edit-owned')).not.toBeInTheDocument()
    expect(screen.getByTestId('relationship-actions')).toBeInTheDocument()
  })

  it('keeps the relationship actions for an owned actor pending deletion', async () => {
    const other = localPerson('https://llun.social/users/side', 'side')
    mockGetProfileData.mockResolvedValue(profile(other, true))
    mockDatabase.getActorsForAccount.mockResolvedValue([
      { id: other.id, deletionStatus: 'scheduled' }
    ])

    await renderPage('@side@llun.social')

    expect(screen.queryByTestId('edit-owned')).not.toBeInTheDocument()
    expect(screen.getByTestId('relationship-actions')).toBeInTheDocument()
  })

  it('does not read the account actors for a remote profile', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(localPerson('https://mastodon.social/users/bob', 'bob'), false)
    )

    await renderPage('@bob@mastodon.social')

    expect(mockDatabase.getActorsForAccount).not.toHaveBeenCalled()
    expect(screen.getByTestId('relationship-actions')).toBeInTheDocument()
  })
})

describe('[actor] page avatar description', () => {
  const person = (id: string) =>
    ({
      id,
      type: 'Person',
      preferredUsername: 'main',
      name: 'Main',
      summary: '',
      icon: { type: 'Image', url: 'https://llun.social/api/v1/files/a.jpg' }
    }) as unknown as Actor

  const profile = (p: Actor, isInternalAccount: boolean) => ({
    person: p,
    profileFields: [],
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  const viewer = {
    id: 'https://llun.social/users/viewer',
    account: { id: 'a' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(viewer as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockDatabase.getActorsForAccount.mockResolvedValue([])
    mockDatabase.getActorSettings.mockResolvedValue(undefined)
  })

  const renderPage = async () =>
    render(
      await Page({ params: Promise.resolve({ actor: '@main@llun.social' }) })
    )

  it('uses the saved avatar description of a local profile as alt text', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://llun.social/users/main'), true)
    )
    mockDatabase.getActorSettings.mockImplementation(
      async ({ actorId }: { actorId: string }) =>
        actorId === 'https://llun.social/users/main'
          ? { avatarDescription: ' A smiling woman ' }
          : undefined
    )

    await renderPage()

    expect(screen.getByTestId('avatar-image')).toHaveAttribute(
      'alt',
      'A smiling woman'
    )
  })

  it('reads the viewer settings only once when it is their own profile', async () => {
    mockGetProfileData.mockResolvedValue(profile(person(viewer.id), true))
    mockDatabase.getActorSettings.mockResolvedValue({
      avatarDescription: 'Me'
    })

    await renderPage()

    expect(screen.getByTestId('avatar-image')).toHaveAttribute('alt', 'Me')
    expect(mockDatabase.getActorSettings).toHaveBeenCalledTimes(1)
  })

  it('keeps the alt text empty without a saved description', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://llun.social/users/main'), true)
    )
    await renderPage()
    expect(screen.getByTestId('avatar-image')).toHaveAttribute('alt', '')
  })

  it('does not read settings for a remote profile', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://mastodon.social/users/bob'), false)
    )

    await renderPage()

    expect(mockDatabase.getActorSettings).toHaveBeenCalledTimes(1) // the viewer's
    expect(screen.getByTestId('avatar-image')).toHaveAttribute('alt', '')
  })
})

describe('[actor] page moved banner', () => {
  const person = (movedTo: string | undefined) =>
    ({
      id: 'https://llun.social/users/main',
      type: 'Person',
      preferredUsername: 'main',
      name: 'Main',
      summary: '',
      movedTo
    }) as unknown as Actor

  const profile = (p: Actor) => ({
    person: p,
    profileFields: [],
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount: true,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  const viewer = {
    id: 'https://llun.social/users/viewer',
    account: { id: 'a' }
  }

  const renderPage = async () =>
    render(
      await Page({ params: Promise.resolve({ actor: '@main@llun.social' }) })
    )

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(viewer as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockDatabase.getActorsForAccount.mockResolvedValue([])
    mockDatabase.getActorSettings.mockResolvedValue(undefined)
    mockDatabase.getActorFromId.mockResolvedValue({
      id: 'https://new.example/users/may',
      username: 'may',
      domain: 'new.example'
    })
    mockDatabase.getActorMigrations.mockResolvedValue([])
  })

  it('renders the banner from the stored target, without fetching it', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://new.example/users/may'))
    )

    await renderPage()

    expect(mockDatabase.getActorFromId).toHaveBeenCalledWith({
      id: 'https://new.example/users/may'
    })
    expect(screen.getByText('This profile has moved to')).toBeInTheDocument()
    expect(screen.getByText('@may@new.example')).toBeInTheDocument()
    const go = screen.getByRole('link', { name: /Go to new profile/ })
    expect(go).toHaveAttribute('href', 'https://new.example/users/may')
    expect(go).toHaveAttribute('target', '_blank')
    // The badge beside the name says the profile moved.
    expect(screen.getByText('moved')).toBeInTheDocument()
    // A viewer never gets the owner's way in.
    expect(
      screen.queryByRole('link', { name: /Manage/ })
    ).not.toBeInTheDocument()
    // The follow button is told the profile moved.
    expect(mockRelationshipActionsProps).toHaveBeenCalledWith(
      expect.objectContaining({ targetMoved: true })
    )
  })

  it('soft-links a target that lives on this server', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://llun.social/users/may'))
    )
    mockDatabase.getActorFromId.mockResolvedValue({
      id: 'https://llun.social/users/may',
      username: 'may',
      domain: 'llun.social',
      account: { id: 'acct-2' }
    })

    await renderPage()

    const go = screen.getByRole('link', { name: /Go to new profile/ })
    expect(go).toHaveAttribute('href', '/@may@llun.social')
    expect(go).not.toHaveAttribute('target')
  })

  // A hosted Bluesky identity's row carries its owner's accountId but is not
  // a profile on this server: it links out like any other Bluesky actor.
  it('links out to an account-owned Bluesky target', async () => {
    const blueskyId =
      'https://bsky.app/profile/did:plc:movedmovedmovedmovedmove'
    mockGetProfileData.mockResolvedValue(profile(person(blueskyId)))
    mockDatabase.getActorFromId.mockResolvedValue({
      id: blueskyId,
      username: 'may.bsky.social',
      domain: 'bsky.app',
      account: { id: 'acct-2' }
    })

    await renderPage()

    const go = screen.getByRole('link', { name: /Go to new profile/ })
    expect(go).toHaveAttribute('href', blueskyId)
    expect(go).toHaveAttribute('target', '_blank')
  })

  it('gives the owner the Manage link and the redirect wording', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...viewer,
      id: 'https://llun.social/users/main'
    } as never)
    mockGetProfileData.mockResolvedValue(
      profile(person('https://new.example/users/may'))
    )
    mockDatabase.getActorMigrations.mockResolvedValue([
      { targetActorId: 'https://new.example/users/may', kind: 'redirect' }
    ])

    await renderPage()

    expect(screen.getByRole('link', { name: /Manage/ })).toHaveAttribute(
      'href',
      '/settings/moving'
    )
    expect(
      screen.getByText(
        'You are redirecting from this profile. Followers have not been moved.'
      )
    ).toBeInTheDocument()
  })

  it('reads the kind from the pointer for the owner when the target row is gone', async () => {
    // The target's actor row can disappear (a remote Delete(Person), say)
    // while the redirect still stands: the owner's banner has to keep
    // reading it as a redirect, exactly as Settings › Moving does, instead
    // of falling back to the performed-move wording.
    mockGetActorFromSession.mockResolvedValue({
      ...viewer,
      id: 'https://llun.social/users/main'
    } as never)
    mockGetProfileData.mockResolvedValue(
      profile(person('https://gone.example/users/may'))
    )
    mockDatabase.getActorFromId.mockResolvedValue(null)
    mockDatabase.getActorMigrations.mockResolvedValue([
      { targetActorId: 'https://gone.example/users/may', kind: 'redirect' }
    ])

    await renderPage()

    expect(mockDatabase.getActorMigrations).toHaveBeenCalledWith({
      actorId: 'https://llun.social/users/main'
    })
    expect(
      screen.getByText(
        'You are redirecting from this profile. Followers have not been moved.'
      )
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Manage/ })).toHaveAttribute(
      'href',
      '/settings/moving'
    )
    // Without a stored target there is no way in, only the owner's way to
    // manage the redirect.
    expect(
      screen.queryByRole('link', { name: /Go to new profile/ })
    ).not.toBeInTheDocument()
  })

  it('does not read the migrations for a visitor of a moved profile', async () => {
    // Only the owner's copy depends on the kind, so a visitor's view of a
    // moved profile never pays the migrations query.
    mockGetProfileData.mockResolvedValue(
      profile(person('https://new.example/users/may'))
    )

    await renderPage()

    expect(mockDatabase.getActorMigrations).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        'Follow them at their new profile. Posts here stay as they were.'
      )
    ).toBeInTheDocument()
  })

  it('draws no banner when the profile has not moved', async () => {
    mockGetProfileData.mockResolvedValue(profile(person(undefined)))

    await renderPage()

    expect(
      screen.queryByText('This profile has moved to')
    ).not.toBeInTheDocument()
    expect(mockDatabase.getActorFromId).not.toHaveBeenCalled()
    expect(mockRelationshipActionsProps).toHaveBeenCalledWith(
      expect.objectContaining({ targetMoved: false })
    )
  })

  it('banners and turns Follow off when the target actor is not stored', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://gone.example/users/may'))
    )
    mockDatabase.getActorFromId.mockResolvedValue(null)

    await renderPage()

    // The banner still draws, but without a target there is no way in.
    expect(screen.getByText('This profile has moved')).toBeInTheDocument()
    expect(
      screen.queryByText('This profile has moved to')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Go to new profile/ })
    ).not.toBeInTheDocument()
    // The badge beside the name still says the profile moved.
    expect(screen.getByText('moved')).toBeInTheDocument()
    // The server refuses new follows of a moved account whether or not the
    // target is stored, so Follow is turned off.
    expect(mockRelationshipActionsProps).toHaveBeenCalledWith(
      expect.objectContaining({ targetMoved: true })
    )
  })

  it('clears the banner below md of the floating menu button when signed in', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://new.example/users/may'))
    )
    // Signed in means a usable session actor, not merely a session cookie.
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.social/users/viewer'
    } as never)

    await renderPage()

    const slot = screen.getByTestId('moved-banner-slot')
    expect(slot).toHaveClass(
      'pt-[calc(env(safe-area-inset-top,0px)+64px)]',
      'md:pt-0'
    )
  })

  it('gives the banner no clearance when the floating button is absent', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://new.example/users/may'))
    )
    mockGetServerAuthSession.mockResolvedValue({} as never)

    await renderPage()

    const slot = screen.getByTestId('moved-banner-slot')
    expect(slot).not.toHaveClass('pt-[calc(env(safe-area-inset-top,0px)+64px)]')
    expect(slot).not.toHaveClass('md:pt-0')
  })
})

describe('[actor] page badges and featured tags', () => {
  const person = (id: string) =>
    ({
      id,
      type: 'Person',
      preferredUsername: 'river',
      name: 'River',
      summary: ''
    }) as unknown as Actor

  const profile = (p: Actor, isInternalAccount = false) => ({
    person: p,
    profileFields: [],
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockDatabase.getFeaturedTags.mockResolvedValue([])
  })

  const renderPage = async (actor = '@river@bsky.app') =>
    render(await Page({ params: Promise.resolve({ actor }) }))

  it('marks a Bluesky profile with the butterfly and its short handle', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(
        person('https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx')
      )
    )

    await renderPage()

    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
    expect(screen.getByText('@river')).toBeInTheDocument()
    expect(screen.queryByText('@river@bsky.app')).toBeNull()
  })

  it('leaves the mark off a profile that is not Bluesky', async () => {
    mockGetProfileData.mockResolvedValue(
      profile(person('https://mastodon.social/users/river'))
    )

    await renderPage()

    expect(screen.queryByTitle('Bluesky')).toBeNull()
    expect(screen.getByText('@river@bsky.app')).toBeInTheDocument()
  })

  it('renders the featured tags in the header', async () => {
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileData.mockResolvedValue(
      profile(person('https://llun.social/users/river'), true)
    )
    mockDatabase.getFeaturedTags.mockResolvedValue([
      { id: 'tag-1', name: 'birds', statusesCount: 3, lastStatusAt: null }
    ])
    vi.mocked(getMastodonFeaturedTag).mockReturnValueOnce({
      id: 'tag-1',
      name: 'birds',
      url: 'https://llun.social/@river/tagged/birds',
      statuses_count: '3',
      last_status_at: null
    })

    await renderPage('@river@llun.social')

    expect(screen.getByText('Featured hashtags')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /#birds/ })).toHaveAttribute(
      'href',
      '/tags/birds'
    )
  })
})

describe('[actor] page RSS feed', () => {
  const localProfile = (isInternalAccount = true) => ({
    person: {
      id: 'https://llun.social/users/river',
      type: 'Person',
      preferredUsername: 'river',
      name: 'River',
      summary: ''
    } as unknown as Actor,
    profileFields: [],
    statuses: [],
    statusesCount: 0,
    statusPagination: { nextPageUrl: null, prevPageUrl: null },
    attachments: [],
    followingCount: 0,
    followersCount: 0,
    isInternalAccount,
    hasFitnessData: false,
    gallerySubviews: [],
    isPixelfed: false
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockDatabase.getFeaturedTags.mockResolvedValue([])
    mockGetProfileFeedUrl.mockResolvedValue('https://llun.social/@river.rss')
    mockGetProfileFitnessFeedUrl.mockResolvedValue(null)
  })

  const renderPage = async () =>
    render(
      await Page({ params: Promise.resolve({ actor: '@river@llun.social' }) })
    )

  it.each([
    { viewer: 'a signed-out visitor', session: null },
    {
      viewer: 'a signed-in visitor',
      session: { user: { email: 'viewer@llun.social' } }
    }
  ])('hands the feed to the actions for $viewer', async ({ session }) => {
    mockGetServerAuthSession.mockResolvedValue(session as never)
    mockGetProfileData.mockResolvedValue(localProfile())

    await renderPage()

    // The actions show it: an icon for a signed-out visitor, a ⋯ menu item
    // for a signed-in one (ProfileRelationshipActions' own tests).
    expect(screen.getByTestId('relationship-actions')).toHaveAttribute(
      'data-feed-url',
      'https://llun.social/@river.rss'
    )
    expect(mockGetProfileFeedUrl).toHaveBeenCalledWith('river', 'llun.social')
  })

  it('puts the feed icon beside Edit profile on the own profile', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'river@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.social/users/river',
      account: { id: 'account-1' }
    } as never)
    mockGetProfileData.mockResolvedValue(localProfile())

    await renderPage()

    const edit = screen.getByRole('link', { name: 'Edit profile' })
    const link = screen.getByRole('link', { name: 'RSS feed' })
    expect(edit.parentElement).toContainElement(link)
  })

  it('passes the feed icon into the owned-profile row', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'river@llun.social' }
    } as never)
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.social/users/main',
      account: { id: 'account-1' }
    } as never)
    mockDatabase.getActorsForAccount.mockResolvedValue([
      { id: 'https://llun.social/users/main' },
      { id: 'https://llun.social/users/river' }
    ])
    mockGetProfileData.mockResolvedValue(localProfile())

    await renderPage()

    expect(screen.getByTestId('edit-owned-row')).toContainElement(
      screen.getByRole('link', { name: 'RSS feed' })
    )
  })

  it('shows no icon for a profile without a feed', async () => {
    mockGetProfileFeedUrl.mockResolvedValue(null)
    mockGetProfileData.mockResolvedValue(localProfile())

    await renderPage()

    expect(screen.queryByRole('link', { name: 'RSS feed' })).toBeNull()
  })

  it('never looks a feed up for a remote profile', async () => {
    mockGetProfileData.mockResolvedValue(localProfile(false))

    await renderPage()

    expect(screen.queryByRole('link', { name: 'RSS feed' })).toBeNull()
    expect(mockGetProfileFeedUrl).not.toHaveBeenCalled()
  })

  it('announces the feed in the page head', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: '@river@llun.social' })
    })

    expect(metadata).toEqual({
      title: '@river@llun.social',
      alternates: {
        types: {
          'application/rss+xml': [
            {
              url: 'https://llun.social/@river.rss',
              title: '@river@llun.social (RSS)'
            }
          ]
        }
      }
    })
  })

  it('announces and links the fitness feed beside it', async () => {
    const url = 'https://llun.social/@river/fitness.rss'
    mockGetProfileFitnessFeedUrl.mockResolvedValue(url)
    mockGetProfileData.mockResolvedValue({
      ...localProfile(),
      hasFitnessData: true
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: '@river@llun.social' })
    })
    expect(metadata.alternates?.types?.['application/rss+xml']).toEqual([
      {
        url: 'https://llun.social/@river.rss',
        title: '@river@llun.social (RSS)'
      },
      { url, title: '@river@llun.social fitness (RSS)' }
    ])

    await renderPage()
    expect(mockRelationshipActionsProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ fitnessFeedUrl: url })
    )
  })

  it('announces nothing for a profile without a feed', async () => {
    mockGetProfileFeedUrl.mockResolvedValue(null)

    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: '@river@llun.social' })
    })

    expect(metadata).toEqual({ title: '@river@llun.social' })
  })
})
