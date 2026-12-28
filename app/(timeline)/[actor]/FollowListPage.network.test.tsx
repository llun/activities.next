/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { redirect } from 'next/navigation'
import { type ReactNode, isValidElement } from 'react'

import { getProfileIdentity } from '@/app/(timeline)/[actor]/getProfileData'
import { getBlueskyFollowListPage } from '@/lib/client/accounts'
import { PageHeader } from '@/lib/components/page-header'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  canReadBlueskyGraph,
  getBlueskyGraphPage
} from '@/lib/services/bluesky/graph'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { setHostedBlueskyPds } from '@/lib/stub/mergedBlueskyProfile'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { FollowListPage } from './FollowListPage'

const MAYA_ID = 'https://example.com/users/maya'
const BLUESKY_ID = 'https://bsky.app/profile/did:plc:mayamayamayamayamayamaya'
const SAM_ID = 'https://bsky.app/profile/did:plc:samsamsamsamsamsamsamsam'

const blueskyActor = {
  id: BLUESKY_ID,
  username: 'maya.pds.example.com',
  domain: 'bsky.app',
  followersCount: 54,
  followingCount: 12
}
const sam = {
  id: SAM_ID,
  username: 'sam.bsky.social',
  domain: 'bsky.app',
  name: 'Sam',
  summary: '',
  iconUrl: '',
  headerImageUrl: '',
  followersUrl: '',
  inboxUrl: '',
  sharedInboxUrl: '',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 0
}

const mockDatabase = {
  getFollowers: vi.fn().mockResolvedValue([]),
  getFollowing: vi.fn().mockResolvedValue([]),
  getActorSettings: vi.fn(),
  getActorsFromIds: vi.fn(),
  getActorFromId: vi.fn(),
  getActorFromUsername: vi.fn(),
  getBlueskyOwnerActorId: vi.fn(),
  // The hosted account is up: nobody suspended, the account enabled.
  getPdsRepoStatusActor: vi
    .fn()
    .mockResolvedValue({ suspendedAt: null, account: { disabledAt: null } }),
  getBlueskyHostingProfileId: vi.fn(),
  getPdsRepo: vi.fn().mockResolvedValue(null),
  getBlockRelations: vi.fn().mockResolvedValue([])
}

vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'example.com', mediaStorage: null }),
  getBaseURL: () => 'https://example.com'
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDatabase }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'visited.example' })
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  }),
  usePathname: () => '/@maya@example.com/followers'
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
  getProfileIdentity: vi.fn()
}))
vi.mock('@/lib/client/accounts', () => ({ getBlueskyFollowListPage: vi.fn() }))
// The follow buttons ask the API for their state; not what is tested here.
vi.mock('@/lib/components/follow-action/follow-action', () => ({
  FollowAction: () => null
}))
vi.mock('@/lib/services/bluesky/graph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/graph')>()),
  canReadBlueskyGraph: vi.fn(),
  getBlueskyGraphPage: vi.fn()
}))

// A hosted repo that is on, for an approved, confirmed, enabled account.
const activeRepo = {
  did: 'did:plc:mayamayamayamayamayamaya',
  actorId: BLUESKY_ID,
  status: 'active',
  domain: 'example.com'
}
const activeState = {
  suspendedAt: null,
  deletionStatus: null,
  account: { approvedAt: 1, disabledAt: null, verificationCode: null }
}

const viewer = {
  id: 'https://example.com/users/noor',
  username: 'noor',
  domain: 'example.com',
  account: { id: 'account-noor' }
}

const renderPage = async (
  actor: string,
  search: Record<string, string> = {},
  direction: 'followers' | 'following' = 'followers'
) =>
  render(
    await FollowListPage({
      params: Promise.resolve({ actor }),
      searchParams: Promise.resolve(search),
      direction
    })
  )

// The network menu is loaded lazily (next/dynamic): resolve it before the tests.
beforeAll(async () => {
  await import('@/lib/components/network-menu')
})

const findElement = (
  node: ReactNode,
  type: unknown
): { props: Record<string, unknown> } | null => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type)
      if (found) return found
    }
    return null
  }
  if (!isValidElement(node)) return null
  if (node.type === type) return node as { props: Record<string, unknown> }
  return findElement((node.props as { children?: ReactNode }).children, type)
}

// Radix opens on a key press in jsdom (it has no pointer layout).
const networkRows = async () => {
  const nav = await screen.findByRole('navigation', {
    name: 'Show this profile on'
  })
  fireEvent.keyDown(within(nav).getByRole('button'), { key: 'ArrowDown' })
  return within(await screen.findByRole('menu')).getAllByRole('menuitem')
}

describe('FollowListPage on a merged profile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'noor@example.com' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(viewer as never)
    vi.mocked(getProfileIdentity).mockResolvedValue({
      person: { id: MAYA_ID, preferredUsername: 'maya', name: 'Maya' } as never,
      followersCount: 300,
      followingCount: 40,
      isInternalAccount: true
    })
    mockDatabase.getBlueskyOwnerActorId.mockResolvedValue(BLUESKY_ID)
    mockDatabase.getActorFromId.mockResolvedValue(blueskyActor)
    mockDatabase.getActorsFromIds.mockResolvedValue([sam])
    vi.mocked(canReadBlueskyGraph).mockResolvedValue(true)
  })

  it('offers Fediverse · Bluesky, Fediverse by default, with the fediverse list', async () => {
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    await renderPage('@maya@example.com')
    const rows = await networkRows()
    expect(
      rows.map((row) => [row.textContent, row.getAttribute('href')])
    ).toEqual([
      ['Fediverse', '/@maya@example.com/followers'],
      ['Bluesky', '/@maya@example.com/followers?network=bluesky']
    ])
    expect(rows[0]).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('300 accounts')).toBeInTheDocument()
    expect(mockDatabase.getFollowers).toHaveBeenCalled()
    expect(getBlueskyGraphPage).not.toHaveBeenCalled()
  })

  it('hands the menu to the header for the compact bar, not the content row', async () => {
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    const page = await FollowListPage({
      params: Promise.resolve({ actor: '@maya@example.com' }),
      searchParams: Promise.resolve({}),
      direction: 'followers'
    })
    const header = findElement(page, PageHeader)

    // `mobileBarActions` is the bar below `md` and the title row's end above
    // it; as `actions` the menu would drop into the content under the bar.
    expect(header?.props.mobileBarActions).toBeTruthy()
    expect(header?.props.actions).toBeUndefined()
  })

  it('lists the Bluesky followers from the AppView with the Bluesky count', async () => {
    vi.mocked(getBlueskyGraphPage).mockResolvedValue({
      status: 'ok',
      actorIds: [SAM_ID],
      cursor: 'next'
    })
    await renderPage('@maya@example.com', { network: 'bluesky' })
    expect(getBlueskyGraphPage).toHaveBeenCalledWith(
      mockDatabase,
      viewer,
      expect.objectContaining({
        target: blueskyActor,
        direction: 'followers',
        limit: 50
      })
    )
    expect(screen.getByText('54 accounts')).toBeInTheDocument()
    // The live list loads as its own chunk.
    expect(await screen.findByText('@sam.bsky.social')).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: 'Load more' })
    ).toBeInTheDocument()
    expect(mockDatabase.getFollowers).not.toHaveBeenCalled()
  })

  it.each(['unavailable', 'rate-limited'] as const)(
    'shows Bluesky as not answering, never an empty list, when the read is %s',
    async (status) => {
      vi.mocked(getBlueskyGraphPage).mockResolvedValue({ status })
      await renderPage('@maya@example.com', { network: 'bluesky' }, 'following')
      expect(
        screen.getByText("Bluesky isn't answering right now")
      ).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute(
        'href',
        '/@maya@example.com/following?network=bluesky'
      )
      expect(
        screen.queryByText('Not following anyone yet')
      ).not.toBeInTheDocument()
    }
  )

  it('shows a profile without a merge row as before and ignores network', async () => {
    mockDatabase.getBlueskyOwnerActorId.mockResolvedValue(MAYA_ID)
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    const { container } = await renderPage('@maya@example.com', {
      network: 'bluesky'
    })
    // The menu is lazy: let a pending chunk settle before calling it absent,
    // and count its placeholder as the menu too.
    await act(async () => {})
    expect(
      container.querySelector(
        'nav[aria-label="Show this profile on"], .skeleton'
      )
    ).toBeNull()
    expect(screen.getByText('300 accounts')).toBeInTheDocument()
    expect(getBlueskyGraphPage).not.toHaveBeenCalled()
  })

  it('starts the other network on a fresh list, never with a page loaded on this one', async () => {
    vi.mocked(getBlueskyGraphPage).mockResolvedValue({
      status: 'ok',
      actorIds: [SAM_ID],
      cursor: 'next'
    })
    vi.mocked(getBlueskyFollowListPage).mockResolvedValue({
      accounts: [{ ...sam, id: `${SAM_ID}lena`, username: 'lena.bsky.social' }],
      blockedActorIds: [],
      nextMaxId: null
    })
    const page = (network: string) =>
      FollowListPage({
        params: Promise.resolve({ actor: '@maya@example.com' }),
        searchParams: Promise.resolve({ network }),
        direction: 'followers'
      })
    const { rerender } = render(await page('bluesky'))
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('@lena.bsky.social')).toBeInTheDocument()
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    rerender(await page('activitypub'))
    expect(screen.queryByText('@lena.bsky.social')).not.toBeInTheDocument()
    expect(screen.getByText('No followers yet')).toBeInTheDocument()
  })

  it('does not redirect to a hosting profile that is not a local account', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue(blueskyActor)
    mockDatabase.getBlueskyHostingProfileId.mockResolvedValue(MAYA_ID)
    mockDatabase.getActorFromId.mockResolvedValue({
      id: MAYA_ID,
      username: 'maya',
      domain: 'example.com'
    })
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    await renderPage('@maya.pds.example.com@bsky.app').catch(() => undefined)
    expect(redirect).not.toHaveBeenCalled()
  })

  const visitBlueskyAddress = () => {
    mockDatabase.getActorFromUsername.mockResolvedValue(blueskyActor)
    mockDatabase.getBlueskyHostingProfileId.mockResolvedValue(MAYA_ID)
    mockDatabase.getActorFromId.mockImplementation(
      async ({ id }: { id: string }) =>
        id === MAYA_ID
          ? {
              id: MAYA_ID,
              username: 'maya',
              domain: 'example.com',
              account: { id: 'account-maya' }
            }
          : blueskyActor
    )
    mockDatabase.getActorsFromIds.mockResolvedValue([])
    return renderPage('@maya.pds.example.com@bsky.app')
  }

  it('sends the merged Bluesky address to the profile Bluesky list', async () => {
    await expect(visitBlueskyAddress()).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith(
      '/@maya@example.com/followers?network=bluesky'
    )
  })

  it.each([
    [
      'the Bluesky actor is suspended',
      { suspendedAt: Date.now(), account: { disabledAt: null } }
    ],
    [
      'the account is disabled',
      { suspendedAt: null, account: { disabledAt: Date.now() } }
    ]
  ])(
    'keeps the bsky.app card, revealing no merge, when %s',
    async (_name, state) => {
      mockDatabase.getPdsRepoStatusActor.mockResolvedValueOnce(state)
      vi.mocked(isLocalFederationDomain).mockResolvedValueOnce(false)
      await visitBlueskyAddress()
      expect(redirect).not.toHaveBeenCalled()
      expect(
        screen.getByRole('link', { name: /continue to bsky\.app/i })
      ).toBeInTheDocument()
    }
  )

  describe('signed out', () => {
    // example.com's embedded PDS is on.
    let restorePds: () => void = () => undefined
    beforeAll(() => {
      restorePds = setHostedBlueskyPds({ 'example.com': true })
    })
    afterAll(() => restorePds())

    beforeEach(() => {
      vi.mocked(getServerAuthSession).mockResolvedValue(null)
      vi.mocked(getActorFromSession).mockResolvedValue(null)
      mockDatabase.getActorsFromIds.mockResolvedValue([])
      // Not active until a test says so: no repo row.
      mockDatabase.getPdsRepo.mockResolvedValue(null)
    })

    it('never reads Bluesky while the hosted account is not active', async () => {
      await renderPage('@maya@example.com', { network: 'bluesky' })
      expect(screen.queryByRole('link', { name: 'Bluesky' })).toBeNull()
      expect(screen.queryByText('Open on Bluesky')).toBeNull()
      expect(canReadBlueskyGraph).not.toHaveBeenCalled()
      expect(getBlueskyGraphPage).not.toHaveBeenCalled()
    })

    it("shows an active hosted account's Bluesky count, a sign-in prompt and Open on Bluesky, with no Bluesky read", async () => {
      mockDatabase.getPdsRepo.mockResolvedValue(activeRepo)
      mockDatabase.getPdsRepoStatusActor.mockResolvedValue(activeState)
      await renderPage('@maya@example.com', { network: 'bluesky' })
      expect(screen.getByText('54 accounts')).toBeTruthy()
      expect(
        screen.getByText("Sign in to see this account's followers on Bluesky")
      ).toBeTruthy()
      expect(
        screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')
      ).toBe('/auth/signin?redirectBack=%2F%40maya%40example.com%2Ffollowers')
      const open = screen.getByRole('link', {
        name: /^Open on Bluesky ?\(opens in a new tab\)$/
      })
      expect(open.getAttribute('href')).toBe(
        'https://bsky.app/profile/maya.pds.example.com/followers'
      )
      expect(open.getAttribute('target')).toBe('_blank')
      // Signed out, the menu ends the title row.
      const rows = await networkRows()
      expect(rows[0].getAttribute('href')).toBe('/@maya@example.com/followers')
      expect(rows[1]).toHaveAttribute('aria-current', 'page')
      expect(canReadBlueskyGraph).not.toHaveBeenCalled()
      expect(getBlueskyGraphPage).not.toHaveBeenCalled()
      expect(mockDatabase.getFollowers).not.toHaveBeenCalled()
    })

    it('sends the Bluesky address to the profile list only while the hosted account is active', async () => {
      await visitBlueskyAddress().catch(() => undefined)
      expect(redirect).not.toHaveBeenCalled()
      mockDatabase.getPdsRepo.mockResolvedValue(activeRepo)
      mockDatabase.getPdsRepoStatusActor.mockResolvedValue(activeState)
      await expect(visitBlueskyAddress()).rejects.toThrow('NEXT_REDIRECT')
      expect(redirect).toHaveBeenCalledWith(
        '/@maya@example.com/followers?network=bluesky'
      )
    })

    it("opens the following list on Bluesky as 'follows'", async () => {
      mockDatabase.getPdsRepo.mockResolvedValue(activeRepo)
      mockDatabase.getPdsRepoStatusActor.mockResolvedValue(activeState)
      await renderPage('@maya@example.com', { network: 'bluesky' }, 'following')
      expect(screen.getByText('12 accounts')).toBeTruthy()
      expect(
        screen
          .getByRole('link', {
            name: /^Open on Bluesky ?\(opens in a new tab\)$/
          })
          .getAttribute('href')
      ).toBe('https://bsky.app/profile/maya.pds.example.com/follows')
    })
  })
})
