/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  NotificationFailureAlert,
  NotificationFailuresProvider
} from '@/app/(timeline)/notifications/NotificationFailures'
import { UnreadMarksProvider } from '@/app/(timeline)/notifications/UnreadMarks'
import { createDeferred } from '@/lib/testing/deferred'

import { MarkAllReadButton } from './MarkAllReadButton'

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh })
}))

const mockMarkNotificationsRead = vi.fn()
vi.mock('@/lib/client', () => ({
  markNotificationsRead: (params: { notificationIds: string[] }) =>
    mockMarkNotificationsRead(params)
}))

// Failures are said in the page's one Alert, as on the Notifications page.
// `rowIds` are the loaded rows, each of them marked unread; `unreadIds` what
// the server still has unread.
const renderButton = (
  unreadIds: string[],
  rowIds = unreadIds.map((id) => [id])
) =>
  render(
    <NotificationFailuresProvider>
      <UnreadMarksProvider unreadIds={rowIds.flat()}>
        <NotificationFailureAlert />
        <MarkAllReadButton rowIds={rowIds} unreadIds={unreadIds} />
      </UnreadMarksProvider>
    </NotificationFailuresProvider>
  )

describe('MarkAllReadButton', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // mockReset also drops any unused mock...Once value from an earlier test.
    mockMarkNotificationsRead.mockReset()
    mockMarkNotificationsRead.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanup()
  })

  it('marks all unread ids read in one request and refreshes the page', async () => {
    renderButton(['a', 'b', 'c'])

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }))

    await vi.waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(mockMarkNotificationsRead).toHaveBeenCalledExactlyOnceWith({
      notificationIds: ['a', 'b', 'c']
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('is disabled when there is nothing unread', () => {
    renderButton([])

    expect(
      screen.getByRole('button', { name: /mark all read/i })
    ).toBeDisabled()
  })

  it('disables the button while the request is in flight', async () => {
    const deferred = createDeferred<boolean>()
    mockMarkNotificationsRead.mockReturnValue(deferred.promise)
    renderButton(['a'])
    const button = screen.getByRole('button', { name: /mark all read/i })

    fireEvent.click(button)
    await vi.waitFor(() => expect(button).toBeDisabled())

    deferred.resolve(true)
    await vi.waitFor(() => expect(button).toBeEnabled())
  })

  it.each([
    ['the server rejects the request', () => Promise.resolve(false)],
    ['the request throws', () => Promise.reject(new Error('offline'))]
  ])('shows an error and does not refresh when %s', async (_, impl) => {
    mockMarkNotificationsRead.mockImplementation(impl)
    renderButton(['a'])

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't mark all notifications read."
    )
    expect(mockRefresh).not.toHaveBeenCalled()
    // The button is usable again so the user can retry.
    expect(screen.getByRole('button', { name: /mark all read/i })).toBeEnabled()
  })

  it('clears the error when a retry succeeds', async () => {
    mockMarkNotificationsRead.mockResolvedValueOnce(false)
    renderButton(['a'])
    const button = screen.getByRole('button', { name: /mark all read/i })

    fireEvent.click(button)
    await screen.findByRole('alert')
    fireEvent.click(button)

    // The Alert clears as the retry starts; the refresh follows its answer.
    await vi.waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('hides the badge when nothing is unread', () => {
    renderButton([])

    expect(screen.queryByText(/^\d+\+?$/)).not.toBeInTheDocument()
  })

  it.each([
    [5, '5'],
    [99, '99'],
    [100, '99+']
  ])('shows %s rows marked unread as badge %s', (rowCount, badge) => {
    // Each row a group of two: the count is of rows, not of notifications.
    renderButton(
      [],
      Array.from({ length: rowCount }, (_, index) => [`${index}`, `${index}b`])
    )

    // The kit's Badge, not a hand-made pill, with the noun for a reader.
    const count = screen.getByText(badge)
    expect(count).toHaveAttribute('data-slot', 'badge')
    expect(count).toHaveAttribute('data-tone', 'primary')
    expect(count).toHaveTextContent(`${badge} unread`)
  })
})
