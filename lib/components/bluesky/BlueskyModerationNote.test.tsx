/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

import { getBlueskyAccount } from '@/lib/client/blueskyAccount'
import {
  resetBlueskyAccountStore,
  setLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import type { BlueskyLinkedAccount } from '@/lib/utils/blueskyAccount'

import {
  BlueskyModerationNote,
  useBlueskyModerationReach
} from './BlueskyModerationNote'

vi.mock('@/lib/client/blueskyAccount', () => ({
  getBlueskyAccount: vi.fn()
}))

const viewer = 'https://local.test/users/me'
const blueskyTarget =
  'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'

const linkedAccount = (
  overrides: Partial<BlueskyLinkedAccount> = {}
): BlueskyLinkedAccount => ({
  did: 'did:plc:me1234567890abcdefghijkl',
  handle: 'me.bsky.social',
  pdsUrl: 'https://bsky.social',
  authType: 'oauth',
  domainHandle: false,
  sessionActive: true,
  fullAccess: false,
  missingModeration: false,
  moderationAllowed: true,
  lastSyncedAt: null,
  homePaused: false,
  syncError: null,
  crosspostByDefault: false,
  ...overrides
})

const Reach = ({
  target,
  viewerId,
  active
}: {
  target: string
  viewerId?: string
  active?: boolean
}) => {
  const { reach } = useBlueskyModerationReach(target, viewerId, active)
  return <span data-testid="reach">{reach}</span>
}

afterEach(() => {
  cleanup()
  resetBlueskyAccountStore()
  vi.clearAllMocks()
})

describe('useBlueskyModerationReach', () => {
  it('reaches Bluesky from a signed-in link holding the moderation scopes', () => {
    setLinkedBlueskyAccount(viewer, linkedAccount())
    render(<Reach target={blueskyTarget} viewerId={viewer} />)
    expect(screen.getByTestId('reach')).toHaveTextContent('sent')
  })

  it.each([
    ['a link without the moderation scopes', { moderationAllowed: false }],
    ['a link whose session ended', { sessionActive: false }]
  ])('asks %s to sign in again', (_name, overrides) => {
    setLinkedBlueskyAccount(viewer, linkedAccount(overrides))
    render(<Reach target={blueskyTarget} viewerId={viewer} />)
    expect(screen.getByTestId('reach')).toHaveTextContent('sign-in')
  })

  it('stays here for a fediverse account or a viewer with no link', () => {
    setLinkedBlueskyAccount(viewer, linkedAccount())
    render(<Reach target="https://remote.example/users/a" viewerId={viewer} />)
    expect(screen.getByTestId('reach')).toHaveTextContent('none')
    cleanup()

    setLinkedBlueskyAccount(viewer, null)
    render(<Reach target={blueskyTarget} viewerId={viewer} />)
    expect(screen.getByTestId('reach')).toHaveTextContent('none')
  })

  it('loads the link only for an open dialog about a Bluesky account', async () => {
    vi.mocked(getBlueskyAccount).mockResolvedValue({
      oauthAvailable: true,
      account: linkedAccount(),
      instanceHandle: null
    })
    render(<Reach target={blueskyTarget} viewerId={viewer} active={false} />)
    render(<Reach target="https://remote.example/users/a" viewerId={viewer} />)
    expect(getBlueskyAccount).not.toHaveBeenCalled()
    cleanup()

    render(<Reach target={blueskyTarget} viewerId={viewer} />)
    await waitFor(() =>
      expect(screen.getByTestId('reach')).toHaveTextContent('sent')
    )
    expect(getBlueskyAccount).toHaveBeenCalledTimes(1)
  })
})

describe('BlueskyModerationNote', () => {
  it('says a block is public on Bluesky', () => {
    render(
      <BlueskyModerationNote
        action="block"
        reach="sent"
        targetHandle="alice.bsky.social"
      />
    )
    expect(
      screen.getByText(
        'This also blocks @alice.bsky.social on Bluesky from your linked account. Blocks are public on Bluesky.'
      )
    ).toBeInTheDocument()
  })

  it('says a mute is private on Bluesky', () => {
    render(<BlueskyModerationNote action="mute" reach="sent" />)
    expect(
      screen.getByText(
        'This also mutes them on Bluesky from your linked account. Mutes are private on Bluesky.'
      )
    ).toBeInTheDocument()
  })

  it('links to sign in again when the link cannot reach Bluesky', () => {
    const { container } = render(
      <BlueskyModerationNote
        action="block"
        reach="sign-in"
        targetHandle="@alice.bsky.social"
      />
    )
    expect(
      screen.getByRole('link', { name: 'Sign in to Bluesky again' })
    ).toHaveAttribute('href', '/settings/networks')
    expect(container).toHaveTextContent(
      'Sign in to Bluesky again to block @alice.bsky.social there too; until then this block stays here only.'
    )
  })

  it('shows nothing when the action stays here', () => {
    const { container } = render(
      <BlueskyModerationNote action="block" reach="none" />
    )
    expect(container).toBeEmptyDOMElement()
  })
})
