/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { onTestFinished } from 'vitest'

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
    // Not clearAllMocks, which keeps the `Once` answers a test left unused.
    vi.resetAllMocks()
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

  describe('at once', () => {
    const heart = () => screen.getByRole('button')
    const settle = (
      deferred: { resolve: (value: boolean) => void },
      ok = true
    ) =>
      act(async () => {
        deferred.resolve(ok)
        await new Promise((resolve) => setTimeout(resolve))
      })
    const holdRequests = () => {
      const like = createDeferred<boolean>()
      const unlike = createDeferred<boolean>()
      ;(likeStatus as jest.Mock).mockReturnValueOnce(like.promise)
      ;(undoLikeStatus as jest.Mock).mockReturnValueOnce(unlike.promise)
      return { like, unlike }
    }
    const requests = () => [
      (likeStatus as jest.Mock).mock.calls.length,
      (undoLikeStatus as jest.Mock).mock.calls.length
    ]
    const listen = () => {
      const announced = vi.fn()
      onTestFinished(onLikeChanged(({ isLiked }) => announced(isLiked)))
      return announced
    }

    it('shows the like on the press and tells the page only once it is saved', async () => {
      const { like } = holdRequests()
      const announced = listen()
      const changed = vi.fn()
      render(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, totalLikes: 2 }}
          onLikeChanged={changed}
        />
      )

      fireEvent.click(heart())
      expect(heart()).toHaveAccessibleName('Unlike, 3 likes')
      expect(heart()).toHaveTextContent('3')
      expect(heart()).toBeEnabled()
      expect(heart()).not.toHaveAttribute('aria-disabled')
      expect(changed).not.toHaveBeenCalled()
      expect(announced).not.toHaveBeenCalled()

      await settle(like)
      expect(heart()).toHaveAccessibleName('Unlike, 3 likes')
      expect(changed.mock.calls.map(([, isLiked]) => isLiked)).toEqual([true])
      expect(announced.mock.calls).toEqual([[true]])
    })

    it('sends one more request after a press that changed the answer', async () => {
      const { like, unlike } = holdRequests()
      const announced = listen()
      const changed = vi.fn()
      render(
        <LikeButton
          currentActor={currentActor}
          status={status}
          onLikeChanged={changed}
        />
      )

      fireEvent.click(heart())
      fireEvent.click(heart())
      expect(heart()).toHaveAccessibleName('Like')
      expect(requests()).toEqual([1, 0])

      await settle(like)
      expect(heart()).toHaveAccessibleName('Like')
      expect(requests()).toEqual([1, 1])

      await settle(unlike)
      expect(heart()).toHaveAccessibleName('Like')
      expect(requests()).toEqual([1, 1])
      // Back where it began: nothing for the page to follow.
      expect(changed).not.toHaveBeenCalled()
      expect(announced).not.toHaveBeenCalled()
    })

    it('sends nothing more when the presses come back to the same answer', async () => {
      const { like } = holdRequests()
      render(<LikeButton currentActor={currentActor} status={status} />)

      fireEvent.click(heart())
      fireEvent.click(heart())
      fireEvent.click(heart())
      await settle(like)
      expect(heart()).toHaveAccessibleName('Unlike, 1 like')
      expect(requests()).toEqual([1, 0])
    })

    it('goes back to what the server last confirmed when a request fails', async () => {
      const { like, unlike } = holdRequests()
      const announced = listen()
      render(<LikeButton currentActor={currentActor} status={status} />)

      fireEvent.click(heart())
      fireEvent.click(heart())
      await settle(like)
      await settle(unlike, false)
      expect(heart()).toHaveAccessibleName('Unlike, 1 like')
      expect(screen.getByTestId('like-error')).toHaveTextContent(
        'Failed to unlike post. Please try again.'
      )
      expect(announced.mock.calls).toEqual([[true]])

      // The next press starts afresh.
      ;(undoLikeStatus as jest.Mock).mockResolvedValueOnce(true)
      fireEvent.click(heart())
      expect(screen.queryByTestId('like-error')).not.toBeInTheDocument()
      await act(async () => {})
      expect(heart()).toHaveAccessibleName('Like')
    })

    it('keeps the message when the page follows the like that was saved', async () => {
      const { like, unlike } = holdRequests()
      const Page = () => {
        const [shown, setShown] = useState(status)
        return (
          <LikeButton
            currentActor={currentActor}
            status={shown}
            onLikeChanged={(_, isActorLiked) =>
              setShown({ ...shown, isActorLiked, totalLikes: 1 })
            }
          />
        )
      }
      render(<Page />)

      fireEvent.click(heart())
      fireEvent.click(heart())
      await settle(like)
      await settle(unlike, false)
      expect(heart()).toHaveAccessibleName('Unlike, 1 like')
      expect(screen.getByTestId('like-error')).toBeInTheDocument()
    })

    it('keeps a saved like when an older count comes in and the unlike fails', async () => {
      const { like, unlike } = holdRequests()
      const { rerender } = render(
        <LikeButton currentActor={currentActor} status={status} />
      )
      fireEvent.click(heart())
      fireEvent.click(heart())
      await settle(like)
      rerender(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, totalLikes: 6 }}
        />
      )
      await settle(unlike, false)
      expect(heart()).toHaveAccessibleName('Unlike, 7 likes')
    })

    it('is ready for the next press the moment it has settled', async () => {
      const { like } = holdRequests()
      ;(likeStatus as jest.Mock).mockResolvedValueOnce(true)
      render(<LikeButton currentActor={currentActor} status={status} />)
      fireEvent.click(heart())

      // Inside act React holds back every render but a flushed one, as a
      // browser may until after a press that was already waiting.
      await act(async () => {
        like.resolve(false)
        await new Promise((resolve) => setTimeout(resolve))
        expect(heart()).toHaveAccessibleName('Like')
        heart().click()
      })
      expect(requests()).toEqual([2, 0])
      expect(heart()).toHaveAccessibleName('Unlike, 1 like')
    })

    it('sends nothing more after a failure, whatever was pressed meanwhile', async () => {
      const { like } = holdRequests()
      render(<LikeButton currentActor={currentActor} status={status} />)

      fireEvent.click(heart())
      fireEvent.click(heart())
      fireEvent.click(heart())
      await settle(like, false)
      expect(heart()).toHaveAccessibleName('Like')
      expect(requests()).toEqual([1, 0])
    })

    it('keeps the press over new props for the same post', async () => {
      const { like } = holdRequests()
      const { rerender } = render(
        <LikeButton currentActor={currentActor} status={status} />
      )
      fireEvent.click(heart())
      rerender(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, totalLikes: 7 }}
        />
      )
      expect(heart()).toHaveAccessibleName('Unlike, 8 likes')

      // The server's own count now has the like in it.
      rerender(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, isActorLiked: true, totalLikes: 8 }}
        />
      )
      expect(heart()).toHaveAccessibleName('Unlike, 8 likes')
      await settle(like)
      expect(heart()).toHaveAccessibleName('Unlike, 8 likes')
    })

    it('leaves another post alone when the button moved on to it', async () => {
      const { like } = holdRequests()
      const { rerender } = render(
        <LikeButton currentActor={currentActor} status={status} />
      )
      fireEvent.click(heart())
      rerender(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, id: `${status.id}-next` }}
        />
      )
      expect(heart()).toHaveAccessibleName('Like')
      await settle(like, false)
      expect(heart()).toHaveAccessibleName('Like')
      expect(screen.queryByTestId('like-error')).not.toBeInTheDocument()
    })

    it('still sends the last press after the button is gone', async () => {
      const { like } = holdRequests()
      const { unmount } = render(
        <LikeButton currentActor={currentActor} status={status} />
      )
      fireEvent.click(heart())
      fireEvent.click(heart())
      unmount()
      await settle(like)
      expect(requests()).toEqual([1, 1])
    })

    it('swells the heart only for a press that likes', async () => {
      const { like, unlike } = holdRequests()
      const { container, rerender } = render(
        <LikeButton currentActor={currentActor} status={status} />
      )
      const swelling = () => container.querySelector('.like-swell')
      expect(swelling()).toBeNull()

      fireEvent.click(heart())
      expect(swelling()).not.toBeNull()
      // React's name for it here: jsdom has no AnimationEvent.
      fireEvent(swelling()!, new Event('webkitAnimationEnd', { bubbles: true }))
      expect(swelling()).toBeNull()

      await settle(like)
      fireEvent.click(heart())
      expect(swelling()).toBeNull()

      await settle(unlike)
      rerender(
        <LikeButton
          currentActor={currentActor}
          status={{ ...status, isActorLiked: true, totalLikes: 4 }}
        />
      )
      expect(heart()).toHaveAccessibleName('Unlike, 4 likes')
      expect(swelling()).toBeNull()
    })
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
    const changed = vi.fn()
    rerender(
      <LikeButton
        currentActor={currentActor}
        status={{ ...status, isActorLiked: false, totalLikes: 2 }}
        onLikeChanged={changed}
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
    expect(changed).not.toHaveBeenCalled()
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
