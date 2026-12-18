/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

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

vi.mock('@/lib/components/report-action/report-action', () => ({
  ReportAction: ({
    actorName,
    forwardDomain,
    onReported
  }: {
    actorName?: string
    forwardDomain?: string
    onReported?: () => void
  }) => (
    <button
      type="button"
      data-forward-domain={forwardDomain}
      onClick={() => onReported?.()}
    >
      Report {actorName}
    </button>
  )
}))

vi.mock('@/lib/components/block-action/block-action', () => ({
  BlockAction: ({ targetActorId }: { targetActorId: string }) => (
    <div data-testid="block-action">{targetActorId}</div>
  )
}))

vi.mock('@/lib/components/mute-action/mute-action', () => ({
  MuteAction: ({ targetActorId }: { targetActorId: string }) => (
    <div data-testid="mute-action">{targetActorId}</div>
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
    expect(screen.queryByTestId('mute-action')).not.toBeInTheDocument()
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
    expect(screen.queryByTestId('mute-action')).not.toBeInTheDocument()
    expect(screen.getByTestId('block-action')).toHaveTextContent(
      'https://remote.test/users/blocked'
    )
  })

  it('shows the follow and mute actions when the relationship is not blocked', () => {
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
    expect(screen.getByTestId('mute-action')).toHaveTextContent(
      'https://remote.test/users/open'
    )
    expect(screen.getByTestId('block-action')).toHaveTextContent(
      'https://remote.test/users/open'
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
      expect(row).toContainElement(screen.getByTestId('block-action'))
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
    expect(screen.getByTestId('mute-action')).toBeInTheDocument()
    expect(screen.getByTestId('block-action')).toBeInTheDocument()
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

describe('ProfileRelationshipActions trailing action', () => {
  const rss = <a href="https://llun.test/@local.rss">RSS feed</a>

  it('ends the signed-in row, with the reason under the whole row', () => {
    const reason = 'Link a Bluesky account in Settings to follow here'
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:mayamayamayamayamayamaya"
        targetHandle="maya.pds.example.com@bsky.app"
        isLoggedIn
        relationship={relationship()}
        followDisabledReason={reason}
        trailingAction={rss}
      />
    )
    const link = screen.getByRole('link', { name: 'RSS feed' })
    const row = screen.getByText(reason).previousElementSibling
    expect(row).toContainElement(link)
    expect(row).toContainElement(screen.getByTestId('block-action'))
    expect(row?.lastElementChild).toBe(link)
  })

  it('keeps a refused follow Alert under the row that holds it', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        isLoggedIn
        relationship={relationship()}
        trailingAction={rss}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fail follow' }))
    const alert = screen.getByRole('alert')
    const row = screen.getByTestId('follow-action').parentElement
    expect(row).toContainElement(screen.getByRole('link', { name: 'RSS feed' }))
    expect(row).not.toContainElement(alert)
    expect(alert.parentElement).toContainElement(row)
  })

  it('shows it beside the remote follow dialog to a logged out visitor', async () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://llun.test/users/local"
        targetHandle="local@llun.test"
        isLoggedIn={false}
        relationship={null}
        trailingAction={rss}
      />
    )
    const dialog = await screen.findByTestId('remote-follow-dialog')
    expect(dialog.parentElement).toContainElement(
      screen.getByRole('link', { name: 'RSS feed' })
    )
  })

  it('shows it alone to a logged out visitor of a Bluesky account', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:alice"
        targetHandle="alice.bsky.social@bsky.app"
        isLoggedIn={false}
        relationship={null}
        trailingAction={rss}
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

  it('offers Report, named, and confirms a sent report', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://example.test/users/maya"
        targetHandle="maya@example.test"
        targetName="Maya"
        isLoggedIn
        relationship={relationship()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Report Maya' }))
    expect(screen.getByText(/Report sent/)).toBeInTheDocument()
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
    expect(screen.getByRole('button', { name: 'Report Maya' })).toHaveAttribute(
      'data-forward-domain',
      'example.test'
    )
  })

  it('offers no Report for a Bluesky account', () => {
    render(
      <ProfileRelationshipActions
        targetActorId="https://bsky.app/profile/did:plc:maya"
        targetHandle="maya.bsky.social@bsky.app"
        isLoggedIn
        relationship={relationship()}
      />
    )
    expect(
      screen.queryByRole('button', { name: /^Report/ })
    ).not.toBeInTheDocument()
  })
})
