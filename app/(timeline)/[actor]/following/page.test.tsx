/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { notFound } from 'next/navigation'

import {
  createFollowListActor,
  createFollowRecord,
  createLocalProfileIdentity
} from '@/app/(timeline)/[actor]/followListPage.testUtils'
import {
  getProfileData,
  getProfileIdentity
} from '@/app/(timeline)/[actor]/getProfileData'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page, { generateMetadata } from './page'

const mockDatabase = {
  getFollowing: vi.fn(),
  getActorSettings: vi.fn(),
  getActorsFromIds: vi.fn(),
  getActorFromId: vi.fn(),
  // No merge row: the profile has one network.
  getBlueskyOwnerActorId: vi.fn()
}

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: 'llun.social',
    mediaStorage: null
  }),
  getBaseURL: () => 'https://llun.social'
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers()
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn()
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
const mockNotFound = vi.mocked(notFound)

describe('[actor] following page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockGetProfileIdentity.mockResolvedValue(null)
    mockDatabase.getFollowing.mockReset().mockResolvedValue([])
    mockDatabase.getActorsFromIds.mockReset().mockResolvedValue([])
    mockDatabase.getActorFromId.mockReset().mockResolvedValue(null)
  })

  it('renders FollowList for local actor with following', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'user@llun.social' }
    } as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue({
      person: {
        id: 'https://llun.social/users/localuser',
        preferredUsername: 'localuser'
      } as never,
      followersCount: 0,
      followingCount: 1,
      isInternalAccount: true
    })
    mockDatabase.getFollowing.mockResolvedValue([
      {
        id: 'follow-1',
        actorId: 'https://llun.social/users/localuser',
        targetActorId: 'https://llun.social/users/targetuser',
        status: 'Accepted',
        createdAt: 0,
        updatedAt: 0
      }
    ])
    mockDatabase.getActorsFromIds.mockResolvedValue([
      {
        id: 'https://llun.social/users/targetuser',
        username: 'targetuser',
        domain: 'llun.social',
        name: 'Target User',
        summary: '',
        iconUrl: '',
        headerImageUrl: '',
        followersUrl: 'https://llun.social/users/targetuser/followers',
        inboxUrl: 'https://llun.social/users/targetuser/inbox',
        sharedInboxUrl: 'https://llun.social/inbox',
        followingCount: 0,
        followersCount: 0,
        statusCount: 0,
        lastStatusAt: null,
        createdAt: 0
      }
    ])

    const element = await Page({
      params: Promise.resolve({ actor: '@localuser@llun.social' })
    })
    render(element)

    expect(screen.getByTestId('follow-list')).toBeInTheDocument()
    expect(screen.getByText('1 account')).toBeInTheDocument()
    expect(mockDatabase.getActorsFromIds).toHaveBeenCalledWith({
      ids: ['https://llun.social/users/targetuser']
    })
    expect(mockNotFound).not.toHaveBeenCalled()
    expect(getProfileData).not.toHaveBeenCalled()
  })

  describe('generateMetadata', () => {
    it('sets standard metadata for local actor', async () => {
      mockIsLocalFederationDomain.mockResolvedValue(true)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: '@localuser@llun.social' })
      })

      expect(metadata).toEqual({
        title: '@localuser@llun.social Following'
      })
    })
  })

  it('renders following page with follow list and empty message when profile is found', async () => {
    mockGetServerAuthSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue({
      person: {
        id: 'https://llun.test/users/llun',
        preferredUsername: 'llun'
      } as never,
      followingCount: 0,
      followersCount: 0,
      isInternalAccount: true
    })
    mockDatabase.getFollowing.mockResolvedValue([])

    const result = await Page({
      params: Promise.resolve({ actor: '@llun@llun.test' })
    })

    const { render, screen } = await import('@testing-library/react')
    render(result as React.ReactElement)

    expect(screen.getByText('Following')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Back to profile' })
    ).toHaveAttribute('href', '/@llun@llun.test')
    const followList = screen.getByTestId('follow-list')
    expect(followList).toBeInTheDocument()
    expect(followList).toHaveAttribute(
      'data-empty-message',
      'Not following anyone yet'
    )
  })

  it('renders PageHeader when user is logged in', async () => {
    mockGetActorFromSession.mockResolvedValue({ id: 'actor-1' } as never)
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    } as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue({
      person: {
        id: 'https://llun.test/users/llun',
        preferredUsername: 'llun'
      } as never,
      followingCount: 42,
      followersCount: 0,
      isInternalAccount: true
    })
    mockDatabase.getFollowing.mockResolvedValue([])

    const result = await Page({
      params: Promise.resolve({ actor: '@llun@llun.test' })
    })

    const { render, screen } = await import('@testing-library/react')
    const { container } = render(result as React.ReactElement)

    expect(container.querySelector('.sticky')).toBeInTheDocument()
    expect(screen.getByText('Following')).toBeInTheDocument()
    expect(screen.getByText('42 accounts')).toBeInTheDocument()
    expect(
      screen.getByRole('link', {
        name: 'Back to profile, @llun@llun.test'
      })
    ).toHaveAttribute('href', '/@llun@llun.test')
  })

  it('renders navigation text and following count on a new line without PageHeader when anonymous', async () => {
    mockGetServerAuthSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue({
      person: {
        id: 'https://llun.test/users/llun',
        preferredUsername: 'llun'
      } as never,
      followingCount: 42,
      followersCount: 0,
      isInternalAccount: true
    })
    mockDatabase.getFollowing.mockResolvedValue([])

    const result = await Page({
      params: Promise.resolve({ actor: '@llun@llun.test' })
    })

    const { render, screen } = await import('@testing-library/react')
    const { container } = render(result as React.ReactElement)

    expect(container.querySelector('.sticky')).not.toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: 'Following' })
    expect(heading).toBeInTheDocument()
    const count = screen.getByText('42 accounts')
    expect(count).toBeInTheDocument()
    expect(heading.parentElement).toBe(count.parentElement)
    expect(
      screen.getByRole('link', { name: 'Back to profile' })
    ).toHaveAttribute('href', '/@llun@llun.test')
  })

  it('renders gracefully without count subtitle when followingCount is null', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'user@llun.social' }
    } as never)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue({
      person: {
        id: 'https://llun.social/users/user',
        preferredUsername: 'user'
      } as never,
      followersCount: 10,
      followingCount: null,
      isInternalAccount: false
    })
    mockDatabase.getFollowing.mockResolvedValue([])

    const element = await Page({
      params: Promise.resolve({ actor: '@user@llun.social' })
    })
    render(element)

    expect(screen.getByText('Following')).toBeInTheDocument()
    expect(screen.queryByText(/accounts/)).not.toBeInTheDocument()
  })

  it('hydrates followings in batch preserving follow order and filtering missing actors', async () => {
    mockGetServerAuthSession.mockResolvedValue(null)
    mockIsLocalFederationDomain.mockResolvedValue(true)
    mockGetProfileIdentity.mockResolvedValue(
      createLocalProfileIdentity({ followersCount: 0, followingCount: 2 })
    )
    mockDatabase.getFollowing.mockResolvedValue([
      createFollowRecord({
        id: 'follow-1',
        actorId: 'https://llun.social/users/localuser',
        targetActorId: 'https://llun.social/users/target1',
        timestamp: 2
      }),
      createFollowRecord({
        id: 'follow-2',
        actorId: 'https://llun.social/users/localuser',
        targetActorId: 'https://llun.social/users/missing',
        timestamp: 1
      }),
      createFollowRecord({
        id: 'follow-3',
        actorId: 'https://llun.social/users/localuser',
        targetActorId: 'https://llun.social/users/target2',
        timestamp: 0
      })
    ])
    mockDatabase.getActorsFromIds.mockResolvedValue([
      createFollowListActor('target2', 'Target 2'),
      createFollowListActor('target1', 'Target 1')
    ])

    const element = await Page({
      params: Promise.resolve({ actor: '@localuser@llun.social' })
    })
    render(element)

    expect(mockDatabase.getActorsFromIds).toHaveBeenCalledWith({
      ids: [
        'https://llun.social/users/target1',
        'https://llun.social/users/missing',
        'https://llun.social/users/target2'
      ]
    })
    const followList = screen.getByTestId('follow-list')
    const renderedUsers = within(followList).getAllByTestId(/^user-/)
    expect(renderedUsers).toHaveLength(2)
    expect(renderedUsers[0]).toHaveTextContent('target1')
    expect(renderedUsers[1]).toHaveTextContent('target2')
  })
})
