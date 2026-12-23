/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { getBlueskyAccountState } from '@/lib/services/bluesky/account'
import { getBlueskySharingState } from '@/lib/services/blueskySharing'
import { getHostedBlueskyAccountState } from '@/lib/services/pds/accounts'
import { listHostedAppPasswords } from '@/lib/services/pds/hostedAppPasswords'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'

vi.mock('@/lib/database', () => ({ getDatabase: () => database }))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: async () => ({ user: { email: 'alice@example.com' } })
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))
vi.mock('@/lib/services/bluesky/account', () => ({
  getBlueskyAccountState: vi.fn()
}))
vi.mock('@/lib/services/blueskySharing', () => ({
  getBlueskySharingState: vi.fn()
}))
vi.mock('@/lib/services/pds/accounts', () => ({
  getHostedBlueskyAccountState: vi.fn()
}))
vi.mock('@/lib/services/pds/hostedAppPasswords', () => ({
  listHostedAppPasswords: vi.fn()
}))
vi.mock('@/lib/client', () => ({
  createHostedBlueskyAppPassword: vi.fn(),
  revokeHostedBlueskyAppPassword: vi.fn(),
  updateBlueskySharing: vi.fn(),
  checkBlueskyHandle: vi.fn(),
  createHostedBlueskyAccount: vi.fn(),
  deleteHostedBlueskyAccount: vi.fn(),
  linkBlueskyAppPassword: vi.fn(),
  setBlueskyInstanceHandle: vi.fn(),
  startBlueskySignIn: vi.fn(),
  unlinkBlueskyAccount: vi.fn(),
  updateHostedBlueskyAccount: vi.fn()
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  }
}))

// Radix measures the switch's hidden form input with a ResizeObserver, which
// jsdom does not have.
beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const database = { getAccountBirthDate: vi.fn() }
const actor = {
  id: 'https://personal.example/users/alice',
  account: { id: 'account' }
}

describe('/settings/networks', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    database.getAccountBirthDate.mockResolvedValue(null)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
    vi.mocked(listHostedAppPasswords).mockResolvedValue({ appPasswords: [] })
    vi.mocked(getBlueskyAccountState).mockResolvedValue({
      oauthAvailable: true,
      account: null,
      instanceHandle: null
    })
    vi.mocked(getBlueskySharingState).mockResolvedValue({
      status: 'Off',
      handle: 'alice.personal.example.ap.brid.gy',
      requirements: [],
      federationAllowed: true
    })
    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      available: false,
      pdsEnabled: false,
      pdsHostname: null,
      rotationKeyConfigured: true,
      repo: null,
      handleChoices: [],
      customHandleAllowed: false,
      movedTo: null,
      moveOut: null,
      clientSignIn: false,
      oauth: false,
      spacesKey: null
    })
  })

  it('renders the current profile’s stored state in one shared form box', async () => {
    const { container } = render(await Page())
    expect(
      screen.getByRole('heading', { name: 'Other networks' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('switch', { name: 'Share my posts on Bluesky' })
    ).not.toBeChecked()
    expect(
      screen.getByText(
        'To follow someone on Bluesky, search for their handle, like alice.bsky.social.'
      )
    ).toBeInTheDocument()
    expect(container.querySelectorAll('[data-slot="frame"]')).toHaveLength(2)
    expect(getBlueskyAccountState).toHaveBeenCalledWith(database, actor)
    expect(getBlueskySharingState).toHaveBeenCalledWith(database, actor)
  })

  describe('with a Bluesky account of its own', () => {
    beforeEach(() => {
      vi.mocked(getBlueskyAccountState).mockResolvedValue({
        oauthAvailable: true,
        account: {
          did: 'did:plc:abc123',
          handle: 'alice.example.com',
          pdsUrl: 'https://pds.example.net',
          authType: 'oauth',
          domainHandle: true,
          sessionActive: true,
          oldSignIn: false,
          missingModeration: false,
          moderationAllowed: true,
          lastSyncedAt: null,
          homePaused: false,
          syncError: null,
          crosspostByDefault: true
        },
        instanceHandle: null
      })
    })

    it('leaves out Bridgy Fed sharing', async () => {
      render(await Page())
      expect(
        screen.queryByRole('heading', { name: 'Share through Bridgy Fed' })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('switch', { name: 'Share my posts on Bluesky' })
      ).not.toBeInTheDocument()
      expect(
        screen.getByText('Use a Bluesky account of your own here.')
      ).toBeInTheDocument()
      expect(screen.queryByText(/let Bridgy Fed copy/)).not.toBeInTheDocument()
    })

    it('leaves out Bridgy Fed sharing for an account hosted here too', async () => {
      const linked = await getBlueskyAccountState(
        database as never,
        actor as never
      )
      vi.mocked(getBlueskyAccountState).mockResolvedValue({
        ...linked,
        account: linked.account && { ...linked.account, authType: 'hosted' }
      })
      render(await Page())
      expect(
        screen.queryByRole('heading', { name: 'Share through Bridgy Fed' })
      ).not.toBeInTheDocument()
    })

    it('still shows Bridgy Fed sharing while it is being set up', async () => {
      vi.mocked(getBlueskySharingState).mockResolvedValue({
        status: 'Setting up',
        handle: 'alice.personal.example.ap.brid.gy',
        requirements: [],
        federationAllowed: true
      })
      render(await Page())
      expect(
        screen.getByRole('heading', { name: 'Share through Bridgy Fed' })
      ).toBeInTheDocument()
      expect(screen.getByText(/let Bridgy Fed copy/)).toBeInTheDocument()
    })

    it('still shows Bridgy Fed sharing while it is on, to turn it off', async () => {
      vi.mocked(getBlueskySharingState).mockResolvedValue({
        status: 'On',
        handle: 'alice.personal.example.ap.brid.gy',
        requirements: [],
        federationAllowed: true
      })
      render(await Page())
      expect(
        screen.getByRole('switch', { name: 'Share my posts on Bluesky' })
      ).toBeChecked()
    })
  })

  it('shows the callback notice from the search params', async () => {
    render(await Page({ searchParams: Promise.resolve({ bluesky: 'linked' }) }))
    expect(screen.getByText('Bluesky account linked.')).toBeInTheDocument()
  })

  it('hides the hosted account card when the domain cannot host one', async () => {
    render(await Page())
    expect(
      screen.queryByRole('heading', { name: 'Host my Bluesky account here' })
    ).not.toBeInTheDocument()
    expect(getHostedBlueskyAccountState).toHaveBeenCalledWith({
      database,
      actor
    })
  })

  it('shows the hosted account card when the domain can host one', async () => {
    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      available: true,
      pdsEnabled: true,
      pdsHostname: 'pds.example.com',
      rotationKeyConfigured: true,
      repo: null,
      handleChoices: [{ handle: 'alice.pds.example.com', kind: 'pds' }],
      customHandleAllowed: false,
      movedTo: null,
      moveOut: null,
      clientSignIn: false,
      oauth: false,
      spacesKey: null
    })
    render(await Page())
    expect(
      screen.getByRole('heading', { name: 'Host my Bluesky account here' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Create a Bluesky account on this server. Your posts reach Bluesky through pds.example.com.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create Bluesky account' })
    ).toBeInTheDocument()
  })

  it('points at the Birthdate setting only while the account has none', async () => {
    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      available: true,
      pdsEnabled: true,
      pdsHostname: 'pds.example.com',
      rotationKeyConfigured: true,
      repo: {
        did: 'did:plc:abc123',
        handle: 'alice.pds.example.com',
        status: 'active',
        recoveryKeyDid: null
      },
      handleChoices: [],
      customHandleAllowed: true,
      movedTo: null,
      moveOut: null,
      clientSignIn: false,
      oauth: false,
      spacesKey: null
    })

    const { unmount } = render(await Page())
    expect(
      screen.getByText(/Bluesky apps ask for your age/)
    ).toBeInTheDocument()
    // The account exists, so the creation pitch is gone.
    expect(
      screen.getByText('Your Bluesky account on this server.')
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/^Create a Bluesky account on this server/)
    ).not.toBeInTheDocument()
    unmount()

    database.getAccountBirthDate.mockResolvedValue('1990-02-28')
    render(await Page())
    expect(
      screen.queryByText(/Bluesky apps ask for your age/)
    ).not.toBeInTheDocument()
  })

  it('shows the hosted account card for an existing account the server no longer offers', async () => {
    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      available: false,
      pdsEnabled: true,
      pdsHostname: 'pds.example.com',
      rotationKeyConfigured: true,
      repo: {
        did: 'did:plc:abc123',
        handle: 'alice.pds.example.com',
        status: 'active',
        recoveryKeyDid: null
      },
      handleChoices: [],
      customHandleAllowed: true,
      movedTo: null,
      moveOut: null,
      clientSignIn: false,
      oauth: false,
      spacesKey: null
    })
    render(await Page())
    expect(
      screen.getByRole('heading', { name: 'Host my Bluesky account here' })
    ).toBeInTheDocument()
    expect(
      screen.getByText('Your Bluesky account on this server.')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeInTheDocument()
  })

  it('lists the app passwords, offering new ones only while the domain allows app sign-in', async () => {
    const hosted = {
      available: true,
      pdsEnabled: true,
      pdsHostname: 'pds.example.com',
      rotationKeyConfigured: true,
      repo: {
        did: 'did:plc:abc123',
        handle: 'alice.pds.example.com',
        status: 'active' as const,
        recoveryKeyDid: null
      },
      handleChoices: [],
      customHandleAllowed: true,
      movedTo: null,
      moveOut: null
    }
    vi.mocked(listHostedAppPasswords).mockResolvedValue({
      appPasswords: [
        { name: 'Phone', privileged: false, createdAt: 1, lastUsedAt: null }
      ]
    })
    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      ...hosted,
      clientSignIn: false,
      oauth: false,
      spacesKey: null
    })
    const { unmount } = render(await Page())
    expect(listHostedAppPasswords).toHaveBeenCalledWith({ database, actor })
    expect(screen.getByText('Phone')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Create app password' })
    ).not.toBeInTheDocument()
    unmount()

    vi.mocked(getHostedBlueskyAccountState).mockResolvedValue({
      ...hosted,
      clientSignIn: true,
      oauth: false,
      spacesKey: null
    })
    render(await Page())
    expect(
      screen.getByRole('button', { name: 'Create app password' })
    ).toBeInTheDocument()
    expect(listHostedAppPasswords).toHaveBeenCalledWith({ database, actor })
    expect(screen.getByText('Phone')).toBeInTheDocument()
    // This profile has no site password, so the form asks for none.
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
  })

  it('redirects unauthenticated visitors', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null)
    await expect(Page()).rejects.toThrow('redirect:/auth/signin')
    expect(getBlueskyAccountState).not.toHaveBeenCalled()
    expect(getBlueskySharingState).not.toHaveBeenCalled()
  })
})
