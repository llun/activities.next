/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import {
  ProfileRelationshipActions,
  isBlockedRelationship
} from './ProfileRelationshipActions'

vi.mock('@/lib/components/follow-action/follow-action', () => ({
  FollowAction: ({
    targetActorId,
    initialRelationship,
    onError
  }: {
    targetActorId: string
    initialRelationship?: MastodonRelationship | null
    onError?: (message: string | null) => void
  }) => (
    <div
      data-testid="follow-action"
      data-following={String(initialRelationship?.following)}
      data-requested={String(initialRelationship?.requested)}
    >
      {targetActorId}
      <button type="button" onClick={() => onError?.('Follow refused.')}>
        Fail follow
      </button>
    </div>
  )
}))

vi.mock('@/lib/client', () => ({
  getRelationship: vi.fn()
}))

vi.mock('@/lib/components/block-action/block-action', () => ({
  BlockAction: ({ targetActorId }: { targetActorId: string }) => (
    <div data-testid="block-action">{targetActorId}</div>
  )
}))

// The menu and the bell have their own tests; here they show what the row
// hands them.
vi.mock('./ProfileMoreMenu', () => ({
  ProfileMoreMenu: ({
    targetName,
    feedUrl,
    canHideReposts,
    canAddToFeed,
    reportForwardDomain,
    viewerActorId,
    blueskyHandle,
    onReported,
    onFeedsSaved
  }: {
    targetName: string
    feedUrl?: string | null
    canHideReposts: boolean
    canAddToFeed: boolean
    reportForwardDomain?: string
    viewerActorId?: string
    blueskyHandle?: string
    onReported: (sent: { forwarded: boolean; toBluesky: boolean }) => void
    onFeedsSaved: () => void
  }) => (
    <button
      type="button"
      data-testid="more-menu"
      data-feed-url={feedUrl ?? ''}
      data-can-hide-reposts={String(canHideReposts)}
      data-can-add-to-feed={String(canAddToFeed)}
      onDoubleClick={onFeedsSaved}
      data-forward-domain={reportForwardDomain}
      data-viewer={viewerActorId ?? ''}
      data-bluesky-handle={blueskyHandle ?? ''}
      onClick={() =>
        onReported({
          forwarded: Boolean(reportForwardDomain),
          toBluesky: Boolean(blueskyHandle)
        })
      }
    >
      More options for {targetName}
    </button>
  )
}))

vi.mock('./ProfilePostAlertsButton', () => ({
  ProfilePostAlertsButton: ({
    targetName,
    notifying
  }: {
    targetName: string
    notifying: boolean
  }) => (
    <button type="button" data-testid="bell" aria-pressed={notifying}>
      Notify me when {targetName} posts
    </button>
  )
}))

vi.mock('@/lib/components/remote-follow/remote-follow-dialog', () => ({
  RemoteFollowDialog: ({ targetHandle }: { targetHandle: string }) => (
    <div data-testid="remote-follow-dialog">{targetHandle}</div>
  )
}))

const relationship = (
  overrides: Partial<MastodonRelationship> = {}
): MastodonRelationship => ({
  id: 'target',
  following: false,
  showing_reblogs: false,
  notifying: false,
  followed_by: false,
  blocking: false,
  blocked_by: false,
  muting: false,
  muting_notifications: false,
  muting_expires_at: null,
  requested: false,
  requested_by: false,
  domain_blocking: false,
  endorsed: false,
  languages: ['en'],
  note: '',
  ...overrides
})

describe('ProfileRelationshipActions', () => {
  it('offers the remote follow dialog to a logged out visitor', async () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/local"
        targetHandle="local@llun.test"
        isLoggedIn={false}
        relationship={null}
      />
    )

    expect(await screen.findByTestId('remote-follow-dialog')).toHaveTextContent(
      'local@llun.test'
    )
    expect(screen.queryByTestId('follow-action')).not.toBeInTheDocument()
    expect(screen.queryByTestId('more-menu')).not.toBeInTheDocument()
    expect(screen.queryByTestId('block-action')).not.toBeInTheDocument()
  })

  it('offers no remote follow for a Bluesky account', () => {
    const { container } = render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:alice"
        targetHandle="alice.bsky.social@bsky.app"
        isLoggedIn={false}
        relationship={null}
      />
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('does not offer the remote follow dialog to a signed in viewer', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://remote.test/users/open"
        targetHandle="open@remote.test"
        isLoggedIn
        relationship={relationship()}
      />
    )

    expect(screen.queryByTestId('remote-follow-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('follow-action')).toBeInTheDocument()
  })

  it('hides the follow action when the current actor is blocking the profile actor', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://remote.test/users/blocked"
        targetHandle="blocked@remote.test"
        isLoggedIn
        relationship={relationship({ blocking: true })}
      />
    )

    expect(screen.queryByTestId('follow-action')).not.toBeInTheDocument()
    expect(screen.queryByTestId('bell')).not.toBeInTheDocument()
    expect(screen.getByTestId('block-action')).toHaveTextContent(
      'https://remote.test/users/blocked'
    )
    // Report and the feed stay in the menu.
    expect(screen.getByTestId('more-menu')).toBeInTheDocument()
  })

  it('shows Follow and the ⋯ menu, and no bell before following', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://remote.test/users/open"
        targetHandle="open@remote.test"
        isLoggedIn
        relationship={relationship()}
      />
    )

    expect(screen.getByTestId('follow-action')).toHaveTextContent(
      'https://remote.test/users/open'
    )
    expect(screen.getByTestId('follow-action')).toHaveAttribute(
      'data-following',
      'false'
    )
    expect(screen.getByTestId('more-menu')).toHaveTextContent(
      'More options for open@remote.test'
    )
    expect(screen.queryByTestId('block-action')).not.toBeInTheDocument()
    expect(screen.queryByTestId('bell')).not.toBeInTheDocument()
  })

  it('adds the post alerts bell between Following and ⋯ while following', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://remote.test/users/open"
        targetHandle="open@remote.test"
        targetName="Mira"
        isLoggedIn
        relationship={relationship({ following: true, notifying: true })}
      />
    )
    const row = screen.getByTestId('follow-action').parentElement
    expect(
      Array.from(row?.children ?? []).map((child) =>
        child.getAttribute('data-testid')
      )
    ).toEqual(['follow-action', 'bell', 'more-menu'])
    expect(screen.getByTestId('bell')).toHaveAttribute('aria-pressed', 'true')
    // One line at every width: the row never wraps.
    expect(row).toHaveClass('flex-nowrap')
    expect(row).not.toHaveClass('flex-wrap')
  })

  it('offers no bell and no Hide reposts for a Bluesky account', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:maya"
        targetHandle="maya.bsky.social@bsky.app"
        isLoggedIn
        relationship={relationship({ following: true })}
      />
    )
    expect(screen.queryByTestId('bell')).not.toBeInTheDocument()
    expect(screen.getByTestId('more-menu')).toHaveAttribute(
      'data-can-hide-reposts',
      'false'
    )
    expect(screen.getByTestId('more-menu')).toHaveAttribute(
      'data-can-add-to-feed',
      'false'
    )
  })

  it('treats either block direction as a blocked relationship', () => {
    expect(isBlockedRelationship(relationship({ blocking: true }))).toBe(true)
    expect(isBlockedRelationship(relationship({ blocked_by: true }))).toBe(true)
    expect(isBlockedRelationship(relationship())).toBe(false)
  })

  describe('Follow on a network the viewer cannot follow on', () => {
    const reason = 'Link a Bluesky account in Settings to follow here'
    const renderUnavailable = (following = false) =>
      render(
        <ProfileRelationshipActions
          targetActorId="https://bsky.app/profile/did:plc:mayamayamayamayamayamaya"
          targetHandle="maya.pds.example.com@bsky.app"
          isLoggedIn
          relationship={relationship({ following })}
          followDisabledReason={reason}
        />
      )

    it('disables Follow and names the reason under the whole row', () => {
      renderUnavailable()
      const follow = screen.getByRole('button', { name: 'Follow' })
      expect(follow).toBeDisabled()
      expect(follow).toHaveAccessibleDescription(reason)
      expect(screen.queryByTestId('follow-action')).not.toBeInTheDocument()
      // The line ends where the Follow, Mute and Block row ends.
      const row = screen.getByText(reason).previousElementSibling
      expect(row).toContainElement(follow)
      expect(row).toContainElement(screen.getByTestId('more-menu'))
    })

    it('keeps Unfollow for a viewer who already follows', () => {
      renderUnavailable(true)
      expect(screen.getByTestId('follow-action')).toBeInTheDocument()
      expect(screen.queryByText(reason)).not.toBeInTheDocument()
    })
  })

  it('turns Follow off for a viewer who does not follow a moved profile', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/moved"
        targetHandle="moved@llun.test"
        isLoggedIn
        relationship={relationship()}
        targetMoved
      />
    )

    const turnedOff = screen.getByRole('button', {
      name: /Follow turned off/
    })
    expect(turnedOff).toBeDisabled()
    expect(screen.queryByTestId('follow-action')).not.toBeInTheDocument()
    // Mute and block still make sense on a profile that moved.
    expect(screen.getByTestId('more-menu')).toBeInTheDocument()
  })

  it('keeps Unfollow for a viewer who already follows a moved profile', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/moved"
        targetHandle="moved@llun.test"
        isLoggedIn
        relationship={relationship({ following: true })}
        targetMoved
      />
    )

    expect(screen.getByTestId('follow-action')).toHaveAttribute(
      'data-following',
      'true'
    )
    expect(
      screen.queryByRole('button', { name: /Follow turned off/ })
    ).not.toBeInTheDocument()
  })

  it('keeps the pending request action for a viewer whose request is outstanding', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/moved"
        targetHandle="moved@llun.test"
        isLoggedIn
        relationship={relationship({ requested: true })}
        targetMoved
      />
    )

    expect(screen.getByTestId('follow-action')).toHaveAttribute(
      'data-requested',
      'true'
    )
  })

  it('turns the remote follow dialog off for a logged out visitor to a moved profile', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/moved"
        targetHandle="moved@llun.test"
        isLoggedIn={false}
        relationship={null}
        targetMoved
      />
    )

    expect(
      screen.getByRole('button', { name: /Follow turned off/ })
    ).toBeDisabled()
    expect(screen.queryByTestId('remote-follow-dialog')).not.toBeInTheDocument()
  })
})

describe('ProfileRelationshipActions RSS feed', () => {
  const feedUrl = 'https://llun.test/@local.rss'

  it('hands the feed to the ⋯ menu for a signed-in viewer', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        isLoggedIn
        relationship={relationship()}
        feedUrl={feedUrl}
      />
    )
    expect(screen.getByTestId('more-menu')).toHaveAttribute(
      'data-feed-url',
      feedUrl
    )
    expect(
      screen.queryByRole('link', { name: 'RSS feed' })
    ).not.toBeInTheDocument()
  })

  it('keeps a refused follow Alert under the row that holds the menu', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        isLoggedIn
        relationship={relationship()}
        feedUrl={feedUrl}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fail follow' }))
    const alert = screen.getByRole('alert')
    const row = screen.getByTestId('follow-action').parentElement
    expect(row).toContainElement(screen.getByTestId('more-menu'))
    expect(row).not.toContainElement(alert)
    expect(alert.parentElement).toContainElement(row)
  })

  it('shows the feed button beside the remote follow dialog to a logged out visitor', async () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/local"
        targetHandle="local@llun.test"
        isLoggedIn={false}
        relationship={null}
        feedUrl={feedUrl}
      />
    )
    const dialog = await screen.findByTestId('remote-follow-dialog')
    const link = screen.getByRole('link', { name: 'RSS feed' })
    expect(link).toHaveAttribute('href', feedUrl)
    expect(dialog.parentElement).toContainElement(link)
  })

  it('shows it alone to a logged out visitor of a Bluesky account', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:alice"
        targetHandle="alice.bsky.social@bsky.app"
        isLoggedIn={false}
        relationship={null}
        feedUrl={feedUrl}
      />
    )
    expect(screen.getByRole('link', { name: 'RSS feed' })).toBeInTheDocument()
    expect(screen.queryByTestId('remote-follow-dialog')).not.toBeInTheDocument()
  })
})

describe('ProfileRelationshipActions messages and Report', () => {
  it('shows a refused follow as one Alert under the whole row', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        isLoggedIn
        relationship={relationship()}
      />
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Fail follow' }))
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Follow refused.')
    // Not inside the button row.
    expect(
      screen.getByTestId('follow-action').parentElement
    ).not.toContainElement(alert)
  })

  it('confirms a report the menu sent under the row', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        targetName="Maya"
        isLoggedIn
        relationship={relationship()}
      />
    )
    fireEvent.click(screen.getByTestId('more-menu'))
    expect(
      screen.getByText(
        'Report sent. The moderators of your server will review it.'
      )
    ).toBeInTheDocument()
  })

  it('confirms custom feeds saved from the menu under the row', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        targetName="Maya"
        isLoggedIn
        relationship={relationship()}
      />
    )
    expect(screen.getByTestId('more-menu')).toHaveAttribute(
      'data-can-add-to-feed',
      'true'
    )
    fireEvent.doubleClick(screen.getByTestId('more-menu'))
    expect(screen.getByText('Custom feeds saved.')).toBeInTheDocument()
  })

  it('says where copies of a report went', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        targetName="Maya"
        isLoggedIn
        relationship={relationship()}
        reportForwardDomain="example.test"
      />
    )
    fireEvent.click(screen.getByTestId('more-menu'))
    expect(screen.getByText(/Report sent/)).toHaveTextContent(
      'An anonymous copy is on its way to example.test.'
    )
    cleanup()

    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:maya"
        targetHandle="maya.bsky.social@bsky.app"
        isLoggedIn
        relationship={relationship()}
      />
    )
    fireEvent.click(screen.getByTestId('more-menu'))
    expect(screen.getByText(/Report sent/)).toHaveTextContent(
      'A copy is on its way to Bluesky’s moderators.'
    )
  })

  it('passes the remote server on to Report', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        targetName="Maya"
        isLoggedIn
        relationship={relationship()}
        reportForwardDomain="example.test"
      />
    )
    expect(screen.getByTestId('more-menu')).toHaveAttribute(
      'data-forward-domain',
      'example.test'
    )
  })

  it('offers Report for a Bluesky account, naming its Bluesky handle', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:maya"
        targetHandle="maya.bsky.social@bsky.app"
        isLoggedIn
        relationship={relationship()}
        viewerActorId="https://social.example/users/kade"
      />
    )
    const menu = screen.getByTestId('more-menu')
    // The dialogs say what also reaches Bluesky from the viewer's link.
    expect(menu).toHaveAttribute(
      'data-viewer',
      'https://social.example/users/kade'
    )
    expect(menu).toHaveAttribute('data-bluesky-handle', 'maya.bsky.social')
  })
})
