/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { likeStatus, undoLikeStatus } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { onLikeChanged } from '@/lib/client/likeEvents'
import {
  AlwaysShowCounts,
  PlaybackPreferencesProvider
} from '@/lib/components/preferences/PlaybackPreferencesContext'
import { createDeferred } from '@/lib/testing/deferred'
import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'

import { LikeButton } from './like-button'

vi.mock('@/lib/client', () => ({
  likeStatus: vi.fn(),
  undoLikeStatus: vi.fn()
}))

const connection = vi.hoisted(() => ({ state: 'online' as string }))
vi.mock('@/lib/hooks/useConnectionStatus', () => ({
  useConnectionStatus: () => ({
    state: connection.state,
    nextProbeAt: null,
    probing: false
  })
}))

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const actor: ActorProfile = {
  id: 'https://activities.local/users/llun',
  username: 'llun',
  domain: 'activities.local',
  name: 'Llun',
  followersUrl: 'https://activities.local/users/llun/followers',
  inboxUrl: 'https://activities.local/users/llun/inbox',
  sharedInboxUrl: 'https://activities.local/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: currentTime
}

const currentActor: ActorProfile = {
  ...actor,
  id: 'https://activities.local/users/other',
  username: 'other'
}

const status: StatusNote = {
  id: 'https://activities.local/users/llun/statuses/post-1',
  actorId: actor.id,
  actor,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://activities.local/@llun/post-1',
  text: 'Post content',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
}

describe('LikeButton', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('hides the count, never the button, when the Reading switch is off', () => {
    render(
      <PlaybackPreferencesProvider initialShowCounts={false}>
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, totalLikes: 3 }}
        />
      </PlaybackPreferencesProvider>
    )
    const button = screen.getByRole('button', { name: 'Like' })
    expect(button).not.toHaveTextContent('3')
  })

  it('shows the count on a post’s own page whatever the Reading switch says', () => {
    render(
      <PlaybackPreferencesProvider initialShowCounts={false}>
        <AlwaysShowCounts>
          <LikeButton
            currentActor={currentActor}
            status={{ ...status, totalLikes: 3 }}
          />
        </AlwaysShowCounts>
      </PlaybackPreferencesProvider>
    )
    expect(
      screen.getByRole('button', { name: 'Like, 3 likes' })
    ).toHaveTextContent('3')
  })

  it('disables while liking to avoid duplicate requests', async () => {
    const deferred = createDeferred<boolean>()
    ;(likeStatus as jest.Mock).mockReturnValue(deferred.promise)

    render(<LikeButton currentActor={currentActor} status={status} />)

    const button = screen.getByRole('button', { name: 'Like' })
    fireEvent.click(button)

    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(likeStatus).toHaveBeenCalledTimes(1)

    await act(async () => {
      deferred.resolve(true)
      await deferred.promise
    })

    expect(screen.getByRole('button', { name: 'Unlike, 1 like' })).toBeEnabled()
  })

  it('shows an error and keeps state when liking fails', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(false)

    render(<LikeButton currentActor={currentActor} status={status} />)

    fireEvent.click(screen.getByRole('button', { name: 'Like' }))

    expect(
      await screen.findByText('Failed to like post. Please try again.')
    ).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('like-error')).toHaveAttribute('data-row-overlay')
    expect(screen.getByRole('button', { name: 'Like' })).toBeEnabled()
    expect(screen.queryByText('1')).not.toBeInTheDocument()
  })

  it('pins the error to the end edge and keeps a compact button 24px with a count', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(false)

    render(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, totalLikes: 3 }}
        errorAlign="end"
        size="compact"
      />
    )

    const button = screen.getByRole('button', { name: 'Like, 3 likes' })
    expect(button).toHaveClass('min-h-6')
    expect(button).toHaveClass('py-0.5')
    expect(button).not.toHaveClass('py-1')

    fireEvent.click(button)

    const error = await screen.findByTestId('like-error')
    expect(error).toHaveClass('right-0')
    expect(error).not.toHaveClass('left-0')
  })

  it('defaults the error to the start edge', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(false)

    render(<LikeButton currentActor={currentActor} status={status} />)
    fireEvent.click(screen.getByRole('button', { name: 'Like' }))

    expect(await screen.findByTestId('like-error')).toHaveClass('left-0')
  })

  it('shows an error and keeps state when unliking rejects', async () => {
    ;(undoLikeStatus as jest.Mock).mockRejectedValue(new Error('network down'))

    render(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, isActorLiked: true, totalLikes: 1 }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Unlike, 1 like' }))

    expect(
      await screen.findByText('Failed to unlike post. Please try again.')
    ).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('button', { name: 'Unlike, 1 like' })).toBeEnabled()
  })

  it('shows the server error message when like or unlike rejects with ApiRequestError', async () => {
    ;(likeStatus as jest.Mock).mockRejectedValue(
      new ApiRequestError(
        'Link a Bluesky account in Settings › Other networks to interact with Bluesky posts.',
        422
      )
    )

    render(<LikeButton currentActor={currentActor} status={status} />)

    fireEvent.click(screen.getByRole('button', { name: 'Like' }))

    expect(
      await screen.findByText(
        'Link a Bluesky account in Settings › Other networks to interact with Bluesky posts.'
      )
    ).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('button', { name: 'Like' })).toBeEnabled()
  })

  it('announces a like that changed the state, and not one already in place', async () => {
    const announced = vi.fn()
    const unsubscribe = onLikeChanged(announced)
    const first = createDeferred<boolean>()
    const second = createDeferred<boolean>()
    ;(likeStatus as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Like' }))
    await act(async () => {
      first.resolve(true)
      await first.promise
    })
    expect(announced).toHaveBeenCalledTimes(1)
    expect(announced).toHaveBeenCalledWith({
      statusId: status.id,
      isLiked: true
    })

    // Unliked elsewhere, then this button likes while the post was liked
    // again by another button for it before the request answered.
    rerender(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, isActorLiked: false, totalLikes: 2 }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Like, 2 likes' }))
    rerender(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, isActorLiked: true, totalLikes: 3 }}
      />
    )
    await act(async () => {
      second.resolve(true)
      await second.promise
    })
    expect(announced).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('syncs visible like state when status props update', () => {
    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )

    expect(screen.getByRole('button', { name: 'Like' })).toBeEnabled()

    rerender(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, isActorLiked: true, totalLikes: 3 }}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Unlike, 3 likes' })
    ).toBeEnabled()
  })

  it('clears like errors when status props update', async () => {
    ;(likeStatus as jest.Mock).mockResolvedValue(false)
    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Like' }))

    expect(
      await screen.findByText('Failed to like post. Please try again.')
    ).toHaveAttribute('role', 'alert')

    rerender(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, totalLikes: 1 }}
      />
    )

    expect(screen.queryByTestId('like-error')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Like, 1 like' })).toBeEnabled()
  })
})

describe('LikeButton offline', () => {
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
    render(<LikeButton currentActor={currentActor} status={status} />)
    const button = screen.getByRole('button', { name: 'Like' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    button.focus()
    expect(button).toHaveFocus()

    fireEvent.click(button)

    expect(likeStatus).not.toHaveBeenCalled()
    expect(
      screen.getByText("You're offline", { selector: '[role=alert]' })
    ).toBeInTheDocument()
  })

  it('shows the tooltip on focus', async () => {
    render(<LikeButton currentActor={currentActor} status={status} />)
    act(() => screen.getByRole('button', { name: 'Like' }).focus())

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      "You're offline"
    )
  })

  it('does not pop the tooltip open on going offline after a focus while online', async () => {
    connection.state = 'online'
    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )
    const button = screen.getByRole('button', { name: 'Like' })
    act(() => button.focus())
    act(() => button.blur())

    connection.state = 'offline'
    rerender(<LikeButton currentActor={currentActor} status={status} />)
    await act(async () => {})

    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('does not pop the tooltip open again after an offline, online, offline cycle', async () => {
    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )
    const button = screen.getByRole('button', { name: 'Like' })
    act(() => button.focus())
    expect(await screen.findByRole('tooltip')).toBeInTheDocument()

    connection.state = 'online'
    rerender(<LikeButton currentActor={currentActor} status={status} />)
    act(() => button.blur())
    connection.state = 'offline'
    rerender(<LikeButton currentActor={currentActor} status={status} />)
    await act(async () => {})

    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('drops the native title while offline, keeping the aria-label', () => {
    render(<LikeButton currentActor={currentActor} status={status} />)
    const button = screen.getByRole('button', { name: 'Like' })
    expect(button).not.toHaveAttribute('title')

    connection.state = 'online'
    cleanup()
    render(<LikeButton currentActor={currentActor} status={status} />)
    expect(screen.getByRole('button', { name: 'Like' })).toHaveAttribute(
      'title',
      'Like'
    )
  })

  it('keeps focus and logs no Radix warning when going offline', () => {
    // Radix 1.3.0 reports controlled/uncontrolled switches via console.warn.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    connection.state = 'online'
    const { rerender } = render(
      <LikeButton currentActor={currentActor} status={status} />
    )
    const button = screen.getByRole('button', { name: 'Like' })
    act(() => button.focus())

    connection.state = 'offline'
    rerender(<LikeButton currentActor={currentActor} status={status} />)

    expect(screen.getByRole('button', { name: 'Like' })).toBe(button)
    expect(button).toHaveFocus()
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    error.mockRestore()
    warn.mockRestore()
  })

  it('shows no tooltip on focus or hover while online', async () => {
    connection.state = 'online'
    render(<LikeButton currentActor={currentActor} status={status} />)
    const button = screen.getByRole('button', { name: 'Like' })
    act(() => button.focus())
    fireEvent.pointerMove(button)
    fireEvent.mouseEnter(button)
    await act(async () => {})

    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('has no aria-disabled when unreachable', () => {
    connection.state = 'unreachable'
    render(<LikeButton currentActor={currentActor} status={status} />)
    expect(screen.getByRole('button', { name: 'Like' })).not.toHaveAttribute(
      'aria-disabled'
    )
  })

  it('shows the count on your own post at full strength and makes no request', () => {
    connection.state = 'online'
    render(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, actorId: currentActor.id, totalLikes: 3 }}
      />
    )

    const button = screen.getByRole('button', { name: '3 likes on your post' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('title', '3 likes on your post')
    expect(button.className).toContain('aria-disabled:opacity-100')
    fireEvent.click(button)
    expect(likeStatus).not.toHaveBeenCalled()
  })
})
