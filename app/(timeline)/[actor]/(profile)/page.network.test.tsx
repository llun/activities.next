/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

import { getProfileData } from '@/app/(timeline)/[actor]/getProfileData'
import { getRelationship } from '@/lib/services/accounts/relationship'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { hasLinkedAccount } from '@/lib/services/bluesky/profiles'
import type { Actor } from '@/lib/types/activitypub'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'

const mockDatabase = {
  getFeaturedTags: vi.fn().mockResolvedValue([]),
  getActorSettings: vi.fn().mockResolvedValue(undefined),
  getActorsForAccount: vi.fn().mockResolvedValue([]),
  getActorFromId: vi.fn(),
  getActorMigrations: vi.fn().mockResolvedValue([])
}

vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'example.com', mediaStorage: null }),
  getBaseURL: () => 'https://example.com'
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

vi.mock('@/lib/database', () => ({ getDatabase: () => mockDatabase }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'visited.example' })
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  usePathname: () => '/@maya@example.com'
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))
vi.mock('@/lib/services/federation/domainPolicy', () => ({
  isLocalFederationDomain: vi.fn().mockResolvedValue(true)
}))
vi.mock('@/app/(timeline)/[actor]/getProfileData', () => ({
  getProfileData: vi.fn()
}))
vi.mock('@/lib/services/bluesky/profiles', () => ({
  hasLinkedAccount: vi.fn()
}))
const mockActorTimelines = vi.fn()
vi.mock('@/app/(timeline)/[actor]/ActorTimelines', () => ({
  ActorTimelines: (props: unknown) => {
    mockActorTimelines(props)
    return <div data-testid="actor-timelines" />
  }
}))
vi.mock('@/app/(timeline)/[actor]/ProfileHeaderImage', () => ({
  ProfileHeaderImage: () => <div />
}))
const mockRelationshipActions = vi.fn()
vi.mock('@/app/(timeline)/[actor]/ProfileRelationshipActions', () => ({
  ProfileRelationshipActions: (props: unknown) => {
    mockRelationshipActions(props)
    return <div data-testid="relationship-actions" />
  }
}))
vi.mock('@/lib/services/accounts/relationship', () => ({
  getRelationship: vi.fn().mockResolvedValue(null)
}))
vi.mock('@/lib/types/domain/actor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/types/domain/actor')>()),
  getActorProfile: (actor: unknown) => actor
}))

const MAYA_ID = 'https://example.com/users/maya'
const BLUESKY_ID = 'https://bsky.app/profile/did:plc:mayamayamayamayamayamaya'
const viewer = {
  id: 'https://example.com/users/noor',
  username: 'noor',
  domain: 'example.com',
  account: { id: 'account-noor' }
}

const profile = (
  network?: 'all' | 'activitypub' | 'bluesky',
  merged = true
) => ({
  person: {
    id: MAYA_ID,
    type: 'Person',
    preferredUsername: 'maya',
    name: 'Maya',
    summary: ''
  } as unknown as Actor,
  statuses: [],
  statusesCount: network === 'bluesky' ? 30 : 128,
  statusPagination: { nextPageUrl: null, prevPageUrl: null },
  attachments: [],
  followingCount: network === 'bluesky' ? 12 : 40,
  followersCount: network === 'bluesky' ? 54 : 300,
  isInternalAccount: true,
  profileFields: [],
  hasFitnessData: false,
  gallerySubviews: [],
  ...(merged
    ? {
        mergedBluesky: {
          actorId: BLUESKY_ID,
          did: 'did:plc:mayamayamayamayamayamaya',
          handle: 'maya.pds.example.com'
        },
        network: network ?? 'all'
      }
    : {})
})

const renderPage = async (search: Record<string, string> = {}) =>
  render(
    await Page({
      params: Promise.resolve({ actor: '@maya@example.com' }),
      searchParams: Promise.resolve(search)
    })
  )

describe('[actor] page on a merged profile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'noor@example.com' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(viewer as never)
    vi.mocked(hasLinkedAccount).mockResolvedValue(true)
  })

  it('reads the network from the address', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile('bluesky'))
    await renderPage({ network: 'bluesky' })
    expect(getProfileData).toHaveBeenCalledWith(
      expect.anything(),
      '@maya@example.com',
      true,
      expect.objectContaining({ network: 'bluesky' })
    )
  })

  it('hands the feed the network, the address its menu links to, and no bar of its own', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile())
    await renderPage()
    expect(
      screen.queryByRole('navigation', { name: 'Show this profile on' })
    ).not.toBeInTheDocument()
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({
        network: 'all',
        actorId: MAYA_ID,
        profilePath: '/@maya@example.com',
        initialTab: undefined
      })
    )
  })

  it.each([
    { tab: 'media', initialTab: 'media' },
    { tab: 'nonsense', initialTab: undefined }
  ])('opens ?tab=$tab on the feed', async ({ tab, initialTab }) => {
    vi.mocked(getProfileData).mockResolvedValue(profile('bluesky'))
    await renderPage({ network: 'bluesky', tab })
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ network: 'bluesky', initialTab })
    )
  })

  it('names the Bluesky account under the handle, linking its view', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile())
    await renderPage()
    expect(
      screen.getByRole('link', { name: 'Bluesky · @maya.pds.example.com' })
    ).toHaveAttribute('href', '/@maya@example.com?network=bluesky')
  })

  it('follows the fediverse profile and opens the fediverse lists under All', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile())
    await renderPage()
    expect(mockRelationshipActions).toHaveBeenCalledWith(
      expect.objectContaining({
        targetActorId: MAYA_ID,
        targetHandle: 'maya@example.com',
        followDisabledReason: undefined
      })
    )
    expect(screen.getByRole('link', { name: /Followers/ })).toHaveAttribute(
      'href',
      '/@maya@example.com/followers'
    )
    expect(screen.getByText('300')).toBeInTheDocument()
  })

  it("says the post count under All is the fediverse account's", async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile())
    await renderPage()
    expect(screen.getByText('128')).toBeInTheDocument()
    expect(screen.getByText('Fediverse posts')).toBeInTheDocument()
    expect(screen.queryByText('Posts')).not.toBeInTheDocument()
  })

  it('keeps the plain Posts label under one network', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile('bluesky'))
    await renderPage({ network: 'bluesky' })
    expect(screen.getByText('Posts')).toBeInTheDocument()
    expect(screen.queryByText(/^Fediverse posts?$/)).not.toBeInTheDocument()
  })

  it('follows the Bluesky account and counts and lists Bluesky under Bluesky', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile('bluesky'))
    await renderPage({ network: 'bluesky' })
    expect(getRelationship).toHaveBeenCalledWith(
      expect.objectContaining({ targetActorId: BLUESKY_ID })
    )
    expect(mockRelationshipActions).toHaveBeenCalledWith(
      expect.objectContaining({
        targetActorId: BLUESKY_ID,
        targetHandle: 'maya.pds.example.com@bsky.app',
        followDisabledReason: undefined
      })
    )
    expect(screen.getByRole('link', { name: /Followers/ })).toHaveAttribute(
      'href',
      '/@maya@example.com/followers?network=bluesky'
    )
    expect(screen.getByRole('link', { name: /Following/ })).toHaveAttribute(
      'href',
      '/@maya@example.com/following?network=bluesky'
    )
    expect(screen.getByText('54')).toBeInTheDocument()
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ network: 'bluesky', mediaActorId: BLUESKY_ID })
    )
  })

  it('disables Follow under Bluesky for a viewer with no linked account', async () => {
    vi.mocked(hasLinkedAccount).mockResolvedValue(false)
    vi.mocked(getProfileData).mockResolvedValue(profile('bluesky'))
    await renderPage({ network: 'bluesky' })
    const lastCall = mockRelationshipActions.mock.calls.at(-1)
    expect(lastCall).toBeDefined()
    const { followDisabledReason } = lastCall![0] as {
      followDisabledReason: ReactNode
    }
    render(<>{followDisabledReason}</>)
    expect(screen.getByText(/Link a Bluesky account in/).textContent).toMatch(
      /Link a Bluesky account in Settings › Other networks to follow here/
    )
    // The settings page that fixes it is one tap away.
    expect(
      screen.getByRole('link', { name: 'Settings › Other networks' })
    ).toHaveAttribute('href', '/settings/networks')
  })

  it('opens ?tab= on a profile without a merge row too', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile(undefined, false))
    await renderPage({ tab: 'replies' })
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ network: undefined, initialTab: 'replies' })
    )
  })

  it('renders a profile without a merge row as before', async () => {
    vi.mocked(getProfileData).mockResolvedValue(profile(undefined, false))
    await renderPage({ network: 'bluesky' })
    expect(screen.queryByText(/Bluesky ·/)).not.toBeInTheDocument()
    expect(mockActorTimelines).toHaveBeenCalledWith(
      expect.objectContaining({ network: undefined, mediaActorId: undefined })
    )
    expect(screen.getByRole('link', { name: /Followers/ })).toHaveAttribute(
      'href',
      '/@maya@example.com/followers'
    )
  })
})
