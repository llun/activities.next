/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import {
  removeRelayAction,
  subscribeRelayAction,
  unsubscribeRelayAction
} from '@/app/(timeline)/admin/relays/actions'
import { createDeferred } from '@/lib/testing/deferred'

import { RelayActions } from './RelayActions'

vi.mock('@/app/(timeline)/admin/relays/actions', () => ({
  removeRelayAction: vi.fn(),
  subscribeRelayAction: vi.fn(),
  unsubscribeRelayAction: vi.fn()
}))

const INBOX = 'https://relay.example/inbox'

const postedId = (action: unknown) =>
  (
    vi.mocked(action as () => void).mock.calls[0] as unknown as [FormData]
  )[0].get('id')

describe('RelayActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('asks before unsubscribing, then posts the relay id', async () => {
    render(
      <RelayActions relayId="relay-9" inboxUrl={INBOX} canSubscribe={false} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }))
    const dialog = screen.getByRole('dialog', {
      name: `Unsubscribe from ${INBOX}?`
    })
    expect(unsubscribeRelayAction).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Unsubscribe' }))

    await waitFor(() => expect(unsubscribeRelayAction).toHaveBeenCalledTimes(1))
    expect(postedId(unsubscribeRelayAction)).toBe('relay-9')
  })

  it('asks before removing, and Cancel posts nothing', async () => {
    render(<RelayActions relayId="relay-9" inboxUrl={INBOX} canSubscribe />)

    fireEvent.click(
      screen.getByRole('button', { name: `Remove relay ${INBOX}` })
    )
    fireEvent.click(
      within(
        screen.getByRole('dialog', { name: `Remove relay ${INBOX}?` })
      ).getByRole('button', { name: 'Cancel' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(removeRelayAction).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: `Remove relay ${INBOX}` })
    )
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Remove relay'
      })
    )
    await waitFor(() => expect(removeRelayAction).toHaveBeenCalledTimes(1))
    expect(postedId(removeRelayAction)).toBe('relay-9')
  })

  it('shows Subscribe as busy while its action runs', async () => {
    const deferred = createDeferred<void>()
    vi.mocked(subscribeRelayAction).mockReturnValue(deferred.promise)
    render(<RelayActions relayId="relay-9" inboxUrl={INBOX} canSubscribe />)

    const subscribe = screen.getByRole('button', { name: 'Subscribe' })
    fireEvent.click(subscribe)

    await waitFor(() => expect(subscribe).toHaveAttribute('aria-busy', 'true'))
    expect(subscribe).toHaveAttribute('aria-disabled', 'true')
    expect(postedId(subscribeRelayAction)).toBe('relay-9')

    await act(async () => deferred.resolve())
    await waitFor(() => expect(subscribe).not.toHaveAttribute('aria-busy'))
  })
})
