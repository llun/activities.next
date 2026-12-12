/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { type FC, useEffect, useRef } from 'react'
import { onTestFinished } from 'vitest'

import {
  useNewPost,
  useSuppressFloatingNewPostButton
} from '@/lib/components/new-post/NewPostContext'
import type { NewPostDialogProps } from '@/lib/components/new-post/NewPostDialog'
import { NewPostProvider } from '@/lib/components/new-post/NewPostProvider'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'

const mocks = vi.hoisted(() => ({
  pathname: '/notifications',
  openStatusPath: vi.fn(),
  dialogProps: null as null | Record<string, unknown>
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn() })
}))

vi.mock('@/lib/components/posts/useOpenStatusPath', () => ({
  useOpenStatusPath: () => mocks.openStatusPath
}))

vi.mock('@/lib/utils/getStatusDetailPathClient', () => ({
  getStatusDetailPathClient: async (status: Status) => `/@a/${status.id}`
}))

// The real dialog loads PostBox; a stand-in records what it was given.
vi.mock('next/dynamic', () => ({
  default: () => {
    const Dialog: FC<NewPostDialogProps> = (props) => {
      mocks.dialogProps = props as unknown as Record<string, unknown>
      return props.open ? (
        <div role="dialog" aria-label="New post">
          <button
            type="button"
            onClick={() => props.onPosted({ id: 'status-1' } as Status)}
          >
            Post
          </button>
          <button type="button" onClick={() => props.onOpenChange(false)}>
            Close
          </button>
        </div>
      ) : null
    }
    return Dialog
  }
}))

const profile = {
  id: 'https://example.test/users/alex',
  username: 'alex',
  domain: 'example.test'
} as ActorProfile

const Opener = () => {
  const newPost = useNewPost()
  return (
    <button type="button" onClick={newPost?.openNewPost}>
      Open new post
    </button>
  )
}

const InlineComposer = () => {
  const register = useNewPost()?.registerInlineComposer
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current || !register) return
    return register(ref.current)
  }, [register])
  return (
    <div ref={ref}>
      <textarea aria-label="Top composer" />
    </div>
  )
}

const Suppressor = ({ active }: { active: boolean }) => {
  useSuppressFloatingNewPostButton(active)
  return null
}

const renderProvider = (children: React.ReactNode = <Opener />) =>
  render(
    <NewPostProvider host="example.test" profile={profile} isMediaUploadEnabled>
      {children}
    </NewPostProvider>
  )

const fab = () => screen.queryByRole('button', { name: 'New post' })

describe('NewPostProvider', () => {
  beforeEach(() => {
    mocks.pathname = '/notifications'
    mocks.openStatusPath.mockReset()
    mocks.dialogProps = null
    window.scrollTo = vi.fn()
    window.history.replaceState(null, '', '/notifications')
  })

  it('loads nothing of the composer until New post is opened', () => {
    renderProvider()
    expect(mocks.dialogProps).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open new post' }))
    expect(screen.getByRole('dialog', { name: 'New post' })).toBeInTheDocument()
    expect(mocks.dialogProps).toMatchObject({
      host: 'example.test',
      profile,
      isMediaUploadEnabled: true
    })
  })

  it('keeps the dialog mounted after closing, so the next New post continues it', () => {
    renderProvider()
    fireEvent.click(screen.getByRole('button', { name: 'Open new post' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(mocks.dialogProps).toMatchObject({ open: false })
  })

  it('closes after posting and offers the post in a Posted toast', async () => {
    // The toast dismisses itself after 6 s.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    renderProvider()
    fireEvent.click(screen.getByRole('button', { name: 'Open new post' }))
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const toast = screen.getByRole('status')
    expect(toast).toHaveTextContent('Posted')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'View post' }))
    })
    expect(mocks.openStatusPath).toHaveBeenCalledWith('/@a/status-1')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it("focuses Timeline's own composer instead of opening a dialog", () => {
    mocks.pathname = '/'
    renderProvider(
      <>
        <Opener />
        <InlineComposer />
      </>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open new post' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(mocks.dialogProps).toBeNull()
    expect(screen.getByLabelText('Top composer')).toHaveFocus()
    expect(window.scrollTo).toHaveBeenCalled()
  })

  it('opens with n, but not while typing', () => {
    renderProvider(
      <>
        <Opener />
        <input aria-label="Search" />
      </>
    )
    fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'n' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog', { name: 'New post' })).toBeInTheDocument()
  })

  it('opens once for the home-screen shortcut and drops the query', () => {
    window.history.replaceState(null, '', '/app?new-post')
    mocks.pathname = '/app'
    renderProvider()
    expect(screen.getByRole('dialog', { name: 'New post' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  describe('floating button', () => {
    it('shows on signed-in pages and opens New post', () => {
      renderProvider()
      const button = fab()!
      expect(button).toHaveAttribute('data-new-post-fab')
      expect(button).toHaveClass('md:hidden', 'fixed')
      fireEvent.click(button)
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      // Hidden behind the open composer.
      expect(fab()).not.toBeInTheDocument()
    })

    it('stays off Messages, which has its own message box', () => {
      mocks.pathname = '/messages'
      renderProvider()
      expect(fab()).not.toBeInTheDocument()
    })

    it('hides while a page asks it to', () => {
      const { rerender } = renderProvider(<Suppressor active />)
      expect(fab()).not.toBeInTheDocument()
      rerender(
        <NewPostProvider
          host="example.test"
          profile={profile}
          isMediaUploadEnabled
        >
          <Suppressor active={false} />
        </NewPostProvider>
      )
      expect(fab()).toBeInTheDocument()
    })

    it("hides while Timeline's composer is on screen", () => {
      let callback: IntersectionObserverCallback = () => {}
      const observe = vi.fn()
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(cb: IntersectionObserverCallback) {
            callback = cb
          }
          observe = observe
          disconnect = vi.fn()
        }
      )
      try {
        mocks.pathname = '/'
        renderProvider(<InlineComposer />)
        expect(observe).toHaveBeenCalled()
        act(() =>
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver
          )
        )
        expect(fab()).not.toBeInTheDocument()
        act(() =>
          callback(
            [{ isIntersecting: false } as IntersectionObserverEntry],
            {} as IntersectionObserver
          )
        )
        expect(fab()).toBeInTheDocument()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})
