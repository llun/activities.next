/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { Notification } from '@/lib/types/database/operations'

import Page from './page'

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh, push: vi.fn() }),
  redirect: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getConfig: () => ({ host: 'llun.social' })
}))

const mockGetDatabase = vi.fn()
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockGetDatabase()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => Promise.resolve({ user: { id: 'account-1' } })
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: () =>
    Promise.resolve({ id: 'https://llun.social/users/llun' })
}))

const mockMarkNotificationsRead = vi.fn()
vi.mock('@/lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client')>()),
  markNotificationsRead: (params: unknown) => mockMarkNotificationsRead(params)
}))

const emptyDatabase = {
  getNotifications: vi.fn().mockResolvedValue([]),
  getNotificationsCount: vi.fn().mockResolvedValue(0)
}

describe('notifications page when there is nothing to show', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetDatabase.mockReturnValue(emptyDatabase)
  })

  afterEach(() => cleanup())

  it('says the viewer is caught up on All, with no action to take', async () => {
    render(await Page({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText("You're all caught up")).toBeInTheDocument()
    expect(
      screen.getByText('New activity will show up here.')
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Show all notifications' })
    ).not.toBeInTheDocument()
  })

  it('offers a way back to All when Mentions is empty', async () => {
    render(await Page({ searchParams: Promise.resolve({ type: 'mentions' }) }))

    expect(screen.getByText('No mentions or replies yet.')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Show all notifications' })
    ).toHaveAttribute('href', '/notifications')
    expect(emptyDatabase.getNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ types: ['mention', 'reply'] })
    )
  })

  it('puts the filter tabs and a refresh control in the header', async () => {
    render(await Page({ searchParams: Promise.resolve({ type: 'mentions' }) }))

    expect(screen.getByRole('link', { name: 'Mentions' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    const markAllReadButton = screen.getByRole('button', {
      name: 'Mark all read'
    })
    const refreshButton = screen.getByRole('button', {
      name: 'Refresh notifications'
    })
    expect(
      markAllReadButton.compareDocumentPosition(refreshButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    fireEvent.click(refreshButton)
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })
})

describe('unread notifications on the notifications page', () => {
  const notification = (id: string, isRead: boolean): Notification => ({
    id,
    actorId: 'https://llun.social/users/llun',
    type: 'like',
    sourceActorId: 'https://remote.example/users/bob',
    isRead,
    filtered: false,
    createdAt: 1_750_000_000_000,
    updatedAt: 1_750_000_000_000
  })
  const pageWith = (
    notifications: Notification[],
    searchParams: { page?: string; type?: string } = {}
  ) => {
    mockGetDatabase.mockReturnValue({
      getNotifications: vi.fn().mockResolvedValue(notifications),
      getNotificationsCount: vi.fn().mockResolvedValue(50),
      getMastodonActorFromId: vi.fn().mockResolvedValue(null)
    })
    return Page({ searchParams: Promise.resolve(searchParams) })
  }
  const markedRows = () =>
    screen
      .queryAllByText('Unread')
      .map((label) =>
        label
          .closest('[data-notification-id]')
          ?.getAttribute('data-notification-id')
      )

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('keeps a row marked and counted across pages and tabs once the server has it read', async () => {
    const { rerender } = render(
      await pageWith([notification('new', false), notification('old', true)])
    )
    expect(markedRows()).toEqual(['new'])
    expect(screen.getByText('1', { selector: 'span' })).toHaveTextContent(
      '1 unread'
    )

    rerender(await pageWith([notification('older', true)], { page: '2' }))
    expect(markedRows()).toEqual([])
    rerender(
      await pageWith([notification('mention', true)], { type: 'mentions' })
    )

    rerender(
      await pageWith([notification('new', true), notification('old', true)])
    )
    expect(markedRows()).toEqual(['new'])
    expect(screen.getByText('1', { selector: 'span' })).toHaveTextContent(
      '1 unread'
    )
  })

  it('sends only what is unread when Mark all read is pressed', async () => {
    mockMarkNotificationsRead.mockResolvedValue(true)
    render(
      await pageWith([notification('new', false), notification('old', true)])
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }))

    expect(markedRows()).toEqual([])
    await vi.waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['new']
    })
  })
})
