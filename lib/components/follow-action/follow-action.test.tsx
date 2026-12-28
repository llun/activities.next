/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { follow, getFollowStatus, unfollow } from '@/lib/client'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { FollowAction } from './follow-action'

vi.mock('@/lib/client', () => ({
  follow: vi.fn(),
  unfollow: vi.fn(),
  getFollowStatus: vi.fn()
}))

const connection = vi.hoisted(() => ({ state: 'online' as string }))
vi.mock('@/lib/hooks/useConnectionStatus', () => ({
  useConnectionStatus: () => ({
    state: connection.state,
    nextProbeAt: null,
    probing: false
  })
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

describe('FollowAction', () => {
  const followMock = follow as jest.Mock
  const unfollowMock = unfollow as jest.Mock
  const getFollowStatusMock = getFollowStatus as jest.Mock

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders nothing when not logged in', () => {
    const { container } = render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn={false}
        initialRelationship={relationship()}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('asks for no relationship when not logged in', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn={false}
      />
    )
    expect(getFollowStatusMock).not.toHaveBeenCalled()
  })

  it('initializes as not following from initialRelationship and does not fetch on mount', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({
          following: false,
          requested: false
        })}
      />
    )

    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument()
    expect(getFollowStatusMock).not.toHaveBeenCalled()
  })

  it('initializes as requested from initialRelationship', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ requested: true })}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Requested' })
    ).toBeInTheDocument()
    expect(getFollowStatusMock).not.toHaveBeenCalled()
  })

  it('initializes as following from initialRelationship', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ following: true })}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Following' })
    ).toBeInTheDocument()
    expect(getFollowStatusMock).not.toHaveBeenCalled()
  })

  it('fetches follow status on mount when initialRelationship is undefined', async () => {
    getFollowStatusMock.mockResolvedValue('following')

    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
      />
    )

    await waitFor(() => {
      expect(getFollowStatusMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target'
      })
    })
    expect(
      await screen.findByRole('button', { name: 'Following' })
    ).toBeInTheDocument()
  })

  it('follows account and updates status to requested when approval is pending', async () => {
    followMock.mockResolvedValue(true)
    getFollowStatusMock.mockResolvedValue('requested')

    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))

    await waitFor(() => {
      expect(followMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target'
      })
    })
    expect(
      await screen.findByRole('button', { name: 'Requested' })
    ).toBeInTheDocument()
  })

  it("shows the server's reason when a follow is refused", async () => {
    followMock.mockRejectedValue(
      new Error('Link a Bluesky account in Settings › Other networks.')
    )

    render(
      <FollowAction
        targetActorId="https://bsky.app/profile/did:plc:target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Link a Bluesky account in Settings › Other networks.'
    )
    expect(getFollowStatusMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument()

    // A later success clears it.
    followMock.mockResolvedValue(true)
    getFollowStatusMock.mockResolvedValue('following')
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(
      await screen.findByRole('button', { name: 'Following' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('unfollows account and updates status to not_following', async () => {
    unfollowMock.mockResolvedValue(true)

    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ following: true })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Following' }))

    await waitFor(() => {
      expect(unfollowMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target'
      })
    })
    expect(
      await screen.findByRole('button', { name: 'Follow' })
    ).toBeInTheDocument()
  })

  it('shows Unfollow in red while pointed at or focused', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ following: true })}
      />
    )
    const button = screen.getByRole('button', { name: 'Following' })
    expect(button).toHaveClass('border-input')
    expect(button).not.toHaveAttribute('data-revealed')

    fireEvent.mouseEnter(button)
    expect(button).toHaveAccessibleName('Unfollow')
    expect(button).toHaveAttribute('data-revealed')
    expect(button.className).toContain('data-[revealed]:text-destructive-text')
    fireEvent.mouseLeave(button)
    expect(button).toHaveAccessibleName('Following')

    fireEvent.focus(button)
    expect(button).toHaveAccessibleName('Unfollow')
    fireEvent.blur(button)
    expect(button).toHaveAccessibleName('Following')
    expect(unfollowMock).not.toHaveBeenCalled()
  })

  it('on touch, the first tap shows Unfollow and the second unfollows', async () => {
    unfollowMock.mockResolvedValue(true)
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ following: true })}
      />
    )
    const button = screen.getByRole('button', { name: 'Following' })

    fireEvent.pointerDown(button, { pointerType: 'touch' })
    fireEvent.mouseEnter(button)
    fireEvent.focus(button)
    fireEvent.click(button)
    expect(unfollowMock).not.toHaveBeenCalled()
    expect(button).toHaveAccessibleName('Unfollow')

    fireEvent.pointerDown(button, { pointerType: 'touch' })
    fireEvent.click(button)
    await waitFor(() => expect(unfollowMock).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByRole('button', { name: 'Follow' })
    ).toBeInTheDocument()
  })

  it('is aria-disabled and busy while the request runs, keeps focus, and cannot be sent twice', async () => {
    let resolve: (value: boolean) => void = () => {}
    followMock.mockImplementation(
      () => new Promise<boolean>((done) => (resolve = done))
    )
    getFollowStatusMock.mockResolvedValue('following')
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )
    const button = screen.getByRole('button', { name: 'Follow' })
    button.focus()
    fireEvent.click(button)
    // Not `disabled`: that would drop keyboard focus to the page.
    expect(button).not.toBeDisabled()
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(followMock).toHaveBeenCalledTimes(1)

    await act(async () => resolve(true))
    expect(
      await screen.findByRole('button', { name: /Following|Unfollow/ })
    ).not.toHaveAttribute('aria-disabled')
  })

  it('offline, hands the message to onError instead of a line inside the row, and clears it back online', () => {
    connection.state = 'offline'
    const onError = vi.fn()
    const { rerender } = render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onError={onError}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(onError).toHaveBeenLastCalledWith(
      expect.stringContaining("You're offline")
    )
    expect(screen.queryByRole('status')).toBeNull()
    expect(followMock).not.toHaveBeenCalled()

    connection.state = 'online'
    rerender(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onError={onError}
      />
    )
    expect(onError).toHaveBeenLastCalledWith(null)
  })

  it('shows Requested, not Follow, when the follow went through but the status read fails', async () => {
    followMock.mockResolvedValue(true)
    getFollowStatusMock.mockResolvedValue('not_following')
    const onChange = vi.fn()
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onChange={onChange}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(
      await screen.findByRole('button', { name: /Requested|Cancel request/ })
    ).toBeInTheDocument()
    expect(onChange).toHaveBeenLastCalledWith('requested')
  })

  it('shows Requested and no error when the follow went through but the status read throws', async () => {
    followMock.mockResolvedValue(true)
    getFollowStatusMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const onChange = vi.fn()
    const onError = vi.fn()
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onChange={onChange}
        onError={onError}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(
      await screen.findByRole('button', { name: /Requested|Cancel request/ })
    ).toBeInTheDocument()
    expect(onChange).toHaveBeenLastCalledWith('requested')
    expect(onError).not.toHaveBeenCalledWith(
      expect.stringContaining('Failed to fetch')
    )
  })

  it('reports the new state through onChange after a follow and an unfollow', async () => {
    followMock.mockResolvedValue(true)
    unfollowMock.mockResolvedValue(true)
    getFollowStatusMock.mockResolvedValue('following')
    const onChange = vi.fn()
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onChange={onChange}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('following'))
    fireEvent.click(screen.getByRole('button', { name: /Following|Unfollow/ }))
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('not_following')
    )
  })

  it('hands a refusal to onError instead of showing its own line', async () => {
    followMock.mockRejectedValue(new Error('Not allowed.'))
    const onError = vi.fn()
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
        onError={onError}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    await waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith('Not allowed.')
    )
    expect(onError).toHaveBeenCalledWith(null)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels pending follow request when clicking Requested', async () => {
    unfollowMock.mockResolvedValue(true)

    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ requested: true })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Requested' }))

    await waitFor(() => {
      expect(unfollowMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target'
      })
    })
    expect(
      await screen.findByRole('button', { name: 'Follow' })
    ).toBeInTheDocument()
  })
})

describe('FollowAction offline', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    connection.state = 'offline'
    // Radix Tooltip content measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  })
  afterEach(() => {
    connection.state = 'online'
  })

  it('is aria-disabled but focusable, and a click makes no request', () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )
    const button = screen.getByRole('button', { name: 'Follow' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    button.focus()
    expect(button).toHaveFocus()

    fireEvent.click(button)

    expect(follow).not.toHaveBeenCalled()
    expect(
      screen.getByText("You're offline", { selector: '[role=status]' })
    ).toBeInTheDocument()
  })

  it('shows the tooltip on focus', async () => {
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )
    act(() => screen.getByRole('button', { name: 'Follow' }).focus())

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      "You're offline"
    )
  })

  it('clears the offline message once back online', () => {
    const props = {
      targetActorId: 'https://example.test/users/target',
      isLoggedIn: true,
      initialRelationship: relationship()
    }
    const { rerender } = render(<FollowAction {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(
      screen.getByText("You're offline", { selector: '[role=status]' })
    ).toBeInTheDocument()

    connection.state = 'online'
    rerender(<FollowAction {...props} />)
    connection.state = 'offline'
    rerender(<FollowAction {...props} />)

    expect(
      screen.queryByText("You're offline", { selector: '[role=status]' })
    ).not.toBeInTheDocument()
  })

  it('has no aria-disabled when unreachable', () => {
    connection.state = 'unreachable'
    render(
      <FollowAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )
    expect(screen.getByRole('button', { name: 'Follow' })).not.toHaveAttribute(
      'aria-disabled'
    )
  })
})
