/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { follow, getFollowStatus, unfollow, unmute } from '@/lib/client'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { ProfileRelationshipActions } from './ProfileRelationshipActions'

// The real FollowAction: a message under the row must never remount it.
vi.mock('@/lib/client', () => ({
  follow: vi.fn(),
  unfollow: vi.fn(),
  getFollowStatus: vi.fn(),
  mute: vi.fn(),
  unmute: vi.fn()
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

const connection = vi.hoisted(() => ({ state: 'online' }))
vi.mock('@/lib/hooks/useConnectionStatus', () => ({
  useConnectionStatus: () => ({
    state: connection.state,
    nextProbeAt: null,
    probing: false
  })
}))

vi.mock('@/lib/components/report-action/report-action', () => ({
  ReportAction: ({ onReported }: { onReported?: () => void }) => (
    <button type="button" onClick={() => onReported?.()}>
      Report
    </button>
  )
}))

vi.mock('@/lib/components/block-action/block-action', () => ({
  BlockAction: () => <div data-testid="block-action" />
}))

const followMock = vi.mocked(follow)
const unfollowMock = vi.mocked(unfollow)
const getFollowStatusMock = vi.mocked(getFollowStatus)
const unmuteMock = vi.mocked(unmute)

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
  languages: null,
  note: '',
  ...overrides
})

const renderActions = (initial: MastodonRelationship) =>
  render(
    <ProfileRelationshipActions
      targetActorId="https://llun.test/users/target"
      targetHandle="target@llun.test"
      isLoggedIn
      relationship={initial}
    />
  )

describe('ProfileRelationshipActions with the real FollowAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    connection.state = 'online'
  })

  it('keeps an unfollow when a report notice appears', async () => {
    unfollowMock.mockResolvedValue(true)
    renderActions(relationship({ following: true }))

    fireEvent.click(screen.getByRole('button', { name: /Following|Unfollow/ }))
    expect(
      await screen.findByRole('button', { name: 'Follow' })
    ).toBeInTheDocument()

    const report = screen.getByRole('button', { name: 'Report' })
    report.focus()
    fireEvent.click(report)

    expect(await screen.findByText(/Report sent/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument()
    // The trigger is the same element, so focus stays on it.
    expect(report).toBeInTheDocument()
    expect(report).toHaveFocus()
  })

  it('stays busy through a retry after a refusal, and sends it once', async () => {
    followMock.mockRejectedValueOnce(new Error('Follow refused.'))
    renderActions(relationship())

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText('Follow refused.')).toBeInTheDocument()

    let resolve: (value: boolean) => void = () => {}
    followMock.mockImplementation(
      () => new Promise<boolean>((done) => (resolve = done))
    )
    getFollowStatusMock.mockResolvedValue('following')
    const button = screen.getByRole('button', { name: 'Follow' })
    fireEvent.click(button)
    // The refusal goes away; the same button stays busy.
    expect(screen.queryByText('Follow refused.')).not.toBeInTheDocument()
    expect(button).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(followMock).toHaveBeenCalledTimes(2)

    await act(async () => resolve(true))
    expect(
      await screen.findByRole('button', { name: /Following|Unfollow/ })
    ).toBeInTheDocument()
  })

  it('puts a refused Unmute in the Alert under the whole row, not inside it', async () => {
    unmuteMock.mockRejectedValue(new Error('network'))
    renderActions(relationship({ muting: true }))

    const unmuteButton = screen.getByRole('button', { name: 'Unmute' })
    const row = unmuteButton.closest('.sm\\:flex-nowrap')
    expect(row).not.toBeNull()
    fireEvent.click(unmuteButton)

    const alert = await screen.findByText(
      'Failed to unmute account. Please try again.'
    )
    expect(row!.contains(alert)).toBe(false)
  })

  it('replaces a follow refusal with "Report sent" when the account is then reported', async () => {
    followMock.mockRejectedValueOnce(new Error('Follow refused.'))
    renderActions(relationship())

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText('Follow refused.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Report' }))
    expect(await screen.findByText(/Report sent/)).toBeInTheDocument()
    expect(screen.queryByText('Follow refused.')).not.toBeInTheDocument()
  })

  it('clears a follow refusal once the row is blocked, but keeps "Report sent"', async () => {
    followMock.mockRejectedValueOnce(new Error('Follow refused.'))
    const props = {
      targetActorId: 'https://llun.test/users/target',
      targetHandle: 'target@llun.test',
      isLoggedIn: true
    }
    const { rerender } = render(
      <ProfileRelationshipActions {...props} relationship={relationship()} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText('Follow refused.')).toBeInTheDocument()

    rerender(
      <ProfileRelationshipActions
        {...props}
        relationship={relationship({ blocking: true })}
      />
    )
    expect(screen.queryByText('Follow refused.')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Report' }))
    expect(await screen.findByText(/Report sent/)).toBeInTheDocument()
    rerender(
      <ProfileRelationshipActions
        {...props}
        relationship={relationship({ blocking: true, blocked_by: true })}
      />
    )
    expect(screen.getByText(/Report sent/)).toBeInTheDocument()
  })

  it('drops the offline message when back online, but not a notice that replaced it', async () => {
    const props = {
      targetActorId: 'https://llun.test/users/target',
      targetHandle: 'target@llun.test',
      isLoggedIn: true,
      relationship: relationship()
    }
    connection.state = 'offline'
    const { rerender } = render(<ProfileRelationshipActions {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText(/You're offline/)).toBeInTheDocument()

    connection.state = 'online'
    rerender(<ProfileRelationshipActions {...props} />)
    expect(screen.queryByText(/You're offline/)).not.toBeInTheDocument()

    connection.state = 'offline'
    rerender(<ProfileRelationshipActions {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText(/You're offline/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Report' }))
    expect(await screen.findByText(/Report sent/)).toBeInTheDocument()

    connection.state = 'online'
    rerender(<ProfileRelationshipActions {...props} />)
    expect(screen.getByText(/Report sent/)).toBeInTheDocument()
  })
})
