/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within
} from '@testing-library/react'

import {
  createMockNote,
  mockAlice
} from '@/lib/components/posts/__fixtures__/timeline-context'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import type { GroupedNotification } from '@/lib/services/notifications/groupNotifications'
import type { Mastodon } from '@/lib/types/activitypub'
import type { Status } from '@/lib/types/domain/status'

import { NotificationsList } from './NotificationsList'
import { UnreadMarksProvider } from './UnreadMarks'
import { MarkAllReadButton } from './components/MarkAllReadButton'
import { getNotificationIds } from './notificationIds'

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh, push: vi.fn() })
}))

const mockMarkNotificationsRead = vi.fn()
vi.mock('@/lib/client', () => ({
  markNotificationsRead: (params: { notificationIds: string[] }) =>
    mockMarkNotificationsRead(params),
  follow: vi.fn()
}))

const currentTime = new Date('2026-05-10T09:19:26.175Z').getTime()

const account = {
  id: 'https://other.test/users/alice',
  username: 'alice',
  acct: 'alice@other.test',
  display_name: 'Alice'
} as Mastodon.Account

const makeNotification = (
  id: string,
  overrides: Partial<GroupedNotification> & { status?: Status | null } = {}
) =>
  ({
    id,
    actorId: 'https://llun.test/users/llun',
    type: 'follow',
    sourceActorId: account.id,
    isRead: false,
    filtered: false,
    createdAt: currentTime,
    updatedAt: currentTime,
    account,
    ...overrides
  }) as GroupedNotification & {
    account: Mastodon.Account
    status?: Status | null
  }

// The component creates exactly one IntersectionObserver; capture it so a test
// can report rows as scrolled into view.
let observed: Element[] = []
let triggerIntersection: (
  entries: Partial<IntersectionObserverEntry>[]
) => void = () => {}

class FakeIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    triggerIntersection = (entries) =>
      callback(
        entries as IntersectionObserverEntry[],
        this as unknown as IntersectionObserver
      )
  }
  observe = (element: Element) => {
    observed.push(element)
  }
  disconnect = vi.fn()
  unobserve = vi.fn()
}

const rowFor = (id: string) =>
  observed.find((el) => el.getAttribute('data-notification-id') === id)!

const scrollIntoView = (...ids: string[]) =>
  act(() => {
    triggerIntersection(
      ids.map((id) => ({ isIntersecting: true, target: rowFor(id) }))
    )
  })

// The page as the server renders it for these rows: the marks, Mark all read
// and the list. Rendering it again is what a refresh, a filter tab or another
// page does, since Next.js keeps the page mounted for all three.
const pageOf = (notifications: ReturnType<typeof makeNotification>[]) => {
  const unreadIds = notifications
    .filter((notification) => !notification.isRead)
    .flatMap(getNotificationIds)
  return (
    <UnreadMarksProvider unreadIds={unreadIds}>
      <MarkAllReadButton
        rowIds={notifications.map(getNotificationIds)}
        unreadIds={unreadIds}
      />
      <NotificationsList
        notifications={notifications}
        host="llun.test"
        currentTime={currentTime}
      />
    </UnreadMarksProvider>
  )
}

const renderList = (notifications: ReturnType<typeof makeNotification>[]) =>
  render(pageOf(notifications))

// The rows a reader sees as new: the tint and rule, and the word for a screen
// reader, which must always agree.
const markedRows = () => {
  const rows = Array.from(
    document.querySelectorAll<HTMLElement>('[data-notification-id]')
  )
  const labelled = rows.filter((row) => within(row).queryByText('Unread'))
  expect(rows.filter((row) => row.matches('.border-l-primary'))).toEqual(
    labelled
  )
  return labelled.map((row) => row.dataset.notificationId)
}
const markAllRead = () => screen.getByRole('button', { name: 'Mark all read' })

describe('NotificationsList', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    // mockReset also drops any unused mock...Once value from an earlier test.
    mockMarkNotificationsRead.mockReset()
    observed = []
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    mockMarkNotificationsRead.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('leaves out a notification about a post the viewer’s label settings hide', () => {
    const hidden = createMockNote({
      id: 'https://bsky.app/profile/did:plc:a/post/1',
      actor: mockAlice,
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })
    const own = createMockNote({
      id: 'https://llun.test/users/me/statuses/1',
      actorId: 'https://llun.test/users/me',
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })
    render(
      <PostModerationProvider actorId="https://llun.test/users/me">
        {pageOf([
          makeNotification('n-hidden', { type: 'mention', status: hidden }),
          makeNotification('n-own', { type: 'like', status: own })
        ])}
      </PostModerationProvider>
    )

    expect(
      document.querySelector('[data-notification-id="n-hidden"]')
    ).toBeNull()
    expect(
      document.querySelector('[data-notification-id="n-own"]')
    ).not.toBeNull()
  })

  it('observes only unread rows', () => {
    renderList([
      makeNotification('n-unread'),
      makeNotification('n-read', { isRead: true })
    ])

    expect(
      observed.map((el) => el.getAttribute('data-notification-id'))
    ).toEqual(['n-unread'])
  })

  it('tells the server a row was read after it scrolls into view and refreshes the badge', async () => {
    renderList([makeNotification('n1')])

    scrollIntoView('n1')
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()

    // Pin the 1000 ms debounce on both sides of its boundary.
    await act(() => vi.advanceTimersByTimeAsync(999))
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(1))

    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['n1']
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('keeps a row marked unread after it is seen and the server has it read', async () => {
    const { rerender } = renderList([
      makeNotification('n1'),
      makeNotification('n-read', { isRead: true })
    ])
    expect(markedRows()).toEqual(['n1'])

    scrollIntoView('n1')
    expect(markedRows()).toEqual(['n1'])
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    // What that refresh brings back.
    rerender(
      pageOf([
        makeNotification('n1', { isRead: true }),
        makeNotification('n-read', { isRead: true })
      ])
    )
    expect(markedRows()).toEqual(['n1'])
  })

  it('starts over when the reader leaves the page and comes back', async () => {
    const { unmount } = renderList([makeNotification('n1')])
    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    unmount()

    renderList([makeNotification('n1', { isRead: true })])

    expect(markedRows()).toEqual([])
  })

  it('marks what a refresh brings in beside the rows already marked, and sends only that', async () => {
    const { rerender } = renderList([makeNotification('n1')])
    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))

    rerender(
      pageOf([
        makeNotification('n2'),
        makeNotification('n1', { isRead: true }),
        makeNotification('n0', { isRead: true })
      ])
    )
    expect(markedRows()).toEqual(['n2', 'n1'])

    scrollIntoView('n2')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(mockMarkNotificationsRead).toHaveBeenLastCalledWith({
      notificationIds: ['n2']
    })
    expect(markedRows()).toEqual(['n2', 'n1'])
  })

  it('keeps the mark when a grouped row comes back under a newer id', () => {
    const { rerender } = renderList([
      makeNotification('g1', { groupedIds: ['g1', 'g0'], groupedCount: 2 })
    ])

    rerender(
      pageOf([
        makeNotification('g2', {
          isRead: true,
          groupedIds: ['g2', 'g1', 'g0'],
          groupedCount: 3
        })
      ])
    )

    expect(markedRows()).toEqual(['g2'])
  })

  it('keeps the marks across the filter tabs and pages, an empty one included', () => {
    const { rerender } = renderList([
      makeNotification('n-mention'),
      makeNotification('n-follow')
    ])

    // Mentions shows one of them again, now read, and one All had not loaded.
    rerender(
      pageOf([
        makeNotification('n-mention', { isRead: true }),
        makeNotification('n-older-mention')
      ])
    )
    expect(markedRows()).toEqual(['n-mention', 'n-older-mention'])

    rerender(
      <UnreadMarksProvider unreadIds={[]}>
        <p>No mentions or replies yet.</p>
      </UnreadMarksProvider>
    )
    rerender(
      pageOf([
        makeNotification('n-mention', { isRead: true }),
        makeNotification('n-follow', { isRead: true })
      ])
    )
    expect(markedRows()).toEqual(['n-mention', 'n-follow'])
  })

  it('takes every mark off at once when Mark all read is pressed', async () => {
    const { rerender } = renderList([
      makeNotification('n1'),
      makeNotification('n2')
    ])
    let finish: (didMark: boolean) => void = () => {}
    mockMarkNotificationsRead.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (finish = resolve))
    )

    fireEvent.click(markAllRead())

    // Before the server answers, and through a render that still says unread.
    expect(markedRows()).toEqual([])
    rerender(pageOf([makeNotification('n1'), makeNotification('n2')]))
    expect(markedRows()).toEqual([])
    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['n1', 'n2']
    })
    await act(async () => finish(true))
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(markedRows()).toEqual([])
  })

  it('takes the marks off without a request when the server already has every row read', () => {
    const { rerender } = renderList([makeNotification('n1')])
    rerender(pageOf([makeNotification('n1', { isRead: true })]))
    expect(markedRows()).toEqual(['n1'])
    expect(markAllRead()).toBeEnabled()

    fireEvent.click(markAllRead())

    expect(markedRows()).toEqual([])
    expect(markAllRead()).toBeDisabled()
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()
  })

  it('puts back the marks of the rows still unread when Mark all read fails', async () => {
    const { rerender } = renderList([
      makeNotification('n1'),
      makeNotification('n2')
    ])
    rerender(
      pageOf([makeNotification('n1', { isRead: true }), makeNotification('n2')])
    )
    mockMarkNotificationsRead.mockResolvedValueOnce(false)

    await act(async () => fireEvent.click(markAllRead()))

    expect(markedRows()).toEqual(['n2'])
  })

  it('batches rows that scroll into view within the debounce window into one request', async () => {
    renderList([makeNotification('n1'), makeNotification('n2')])

    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(600))
    scrollIntoView('n2')
    await act(() => vi.advanceTimersByTimeAsync(600))
    // The first row's timer was restarted by the second, so nothing is sent yet.
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()

    await act(() => vi.advanceTimersByTimeAsync(400))

    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['n1', 'n2']
    })
  })

  it('marks every notification in a grouped row as read, not just the representative id', async () => {
    renderList([
      makeNotification('group-head', {
        groupedIds: ['group-head', 'g2', 'g3'],
        groupedCount: 3
      })
    ])

    scrollIntoView('group-head')
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['group-head', 'g2', 'g3']
    })
  })

  it('does not request a row twice when it scrolls into view again', async () => {
    renderList([makeNotification('n1')])

    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(mockMarkNotificationsRead).toHaveBeenCalledTimes(1)
  })

  it('ignores rows that are not intersecting', async () => {
    renderList([makeNotification('n1')])

    act(() => {
      triggerIntersection([{ isIntersecting: false, target: rowFor('n1') }])
    })
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()
    expect(screen.getByText('Unread')).toBeInTheDocument()
  })

  it.each([
    ['the server rejects the request', () => Promise.resolve(false)],
    ['the request throws', () => Promise.reject(new Error('offline'))]
  ])(
    'shows an alert and does not refresh when %s',
    async (_, implementation) => {
      mockMarkNotificationsRead.mockImplementation(implementation)
      renderList([makeNotification('n1')])

      scrollIntoView('n1')
      await act(() => vi.advanceTimersByTimeAsync(1000))

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Notifications could not be marked as read.'
      )
      expect(mockRefresh).not.toHaveBeenCalled()
    }
  )

  it('retries failed ids together with the next row and clears the alert on success', async () => {
    mockMarkNotificationsRead.mockResolvedValueOnce(false)
    renderList([makeNotification('n1'), makeNotification('n2')])

    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    scrollIntoView('n2')
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(mockMarkNotificationsRead).toHaveBeenLastCalledWith({
      notificationIds: ['n1', 'n2']
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('sends the failed ids again when Retry is pressed and clears the alert on success', async () => {
    mockMarkNotificationsRead.mockResolvedValueOnce(false)
    renderList([makeNotification('n1'), makeNotification('n2')])

    scrollIntoView('n1', 'n2')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Notifications could not be marked as read.'
    )
    expect(mockRefresh).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(mockMarkNotificationsRead).toHaveBeenCalledTimes(2)
    expect(mockMarkNotificationsRead).toHaveBeenLastCalledWith({
      notificationIds: ['n1', 'n2']
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('keeps the alert when Retry fails too, and does not send ids that were already marked', async () => {
    mockMarkNotificationsRead.mockResolvedValueOnce(true)
    renderList([makeNotification('n1'), makeNotification('n2')])

    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    mockMarkNotificationsRead.mockResolvedValue(false)
    scrollIntoView('n2')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(mockMarkNotificationsRead).toHaveBeenLastCalledWith({
      notificationIds: ['n2']
    })
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('sends nothing twice while a Retry is in flight and hides the alert on press', async () => {
    mockMarkNotificationsRead.mockResolvedValueOnce(false)
    renderList([makeNotification('n1'), makeNotification('n2')])

    scrollIntoView('n1')
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    let finishRetry: (didMark: boolean) => void = () => {}
    mockMarkNotificationsRead.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (finishRetry = resolve))
    )
    const retry = screen.getByRole('button', { name: 'Retry' })
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // A row scrolling into view mid-retry flushes only its own id.
    scrollIntoView('n2')
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(mockMarkNotificationsRead).toHaveBeenCalledTimes(3)
    expect(mockMarkNotificationsRead).toHaveBeenNthCalledWith(2, {
      notificationIds: ['n1']
    })
    expect(mockMarkNotificationsRead).toHaveBeenNthCalledWith(3, {
      notificationIds: ['n2']
    })

    await act(async () => finishRetry(true))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels a pending mark-read request when unmounted', async () => {
    const { unmount } = renderList([makeNotification('n1')])

    scrollIntoView('n1')
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(2000))

    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()
  })
})
