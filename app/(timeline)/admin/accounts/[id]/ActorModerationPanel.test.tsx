/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import {
  adminApproveAccount,
  adminDeleteAccount,
  adminRejectAccount,
  adminUnsensitiveAccount,
  adminUnsuspendAccount,
  getAdminAccount,
  performAdminAccountAction
} from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import { AdminAccount } from '@/lib/types/mastodon/admin/account'

import { ActorModerationPanel } from './ActorModerationPanel'

vi.mock('@/lib/client', () => ({
  getAdminAccount: vi.fn(),
  performAdminAccountAction: vi.fn(),
  adminUnsuspendAccount: vi.fn(),
  adminUnsilenceAccount: vi.fn(),
  adminUnsensitiveAccount: vi.fn(),
  adminEnableAccount: vi.fn(),
  adminApproveAccount: vi.fn(),
  adminRejectAccount: vi.fn(),
  adminDeleteAccount: vi.fn()
}))

const mockGetAdminAccount = getAdminAccount as unknown as ReturnType<
  typeof vi.fn
>
const mockUnsuspend = adminUnsuspendAccount as unknown as ReturnType<
  typeof vi.fn
>
const mockApprove = adminApproveAccount as unknown as ReturnType<typeof vi.fn>
const mockReject = adminRejectAccount as unknown as ReturnType<typeof vi.fn>
const mockDelete = adminDeleteAccount as unknown as ReturnType<typeof vi.fn>
const mockAction = performAdminAccountAction as unknown as ReturnType<
  typeof vi.fn
>

// A non-null role marks a local (account-backed) actor; remote actors pass
// `role: null`. The panel uses role — not domain — to gate login-scoped actions.
const account = (overrides: Partial<AdminAccount>): AdminAccount =>
  ({
    id: 'acct-1',
    username: 'target',
    domain: null,
    role: {
      id: '-99',
      name: '',
      color: '',
      permissions: '0',
      highlighted: false
    },
    suspended: false,
    silenced: false,
    sensitized: false,
    disabled: false,
    approved: true,
    ...overrides
  }) as AdminAccount

// Presses a button inside the open confirmation.
const confirmWith = (name: string) =>
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name })
  )

describe('ActorModerationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows a Suspended badge and unsuspends a suspended remote actor', async () => {
    mockGetAdminAccount.mockResolvedValue(
      account({ domain: 'remote.example', role: null, suspended: true })
    )
    mockUnsuspend.mockResolvedValue(
      account({ domain: 'remote.example', role: null })
    )

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    await waitFor(() =>
      expect(screen.getByText('Suspended')).toBeInTheDocument()
    )
    // Remote actors (null role) do not expose login-scoped actions.
    expect(screen.queryByText('Disable login')).not.toBeInTheDocument()
    expect(screen.queryByText('Approve')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Unsuspend' }))
    await waitFor(() => expect(mockUnsuspend).toHaveBeenCalledWith('acct-1'))
  })

  it('stops marking media as sensitive without asking', async () => {
    mockGetAdminAccount.mockResolvedValue(account({ sensitized: true }))
    const mockUnsensitive = adminUnsensitiveAccount as unknown as ReturnType<
      typeof vi.fn
    >
    mockUnsensitive.mockResolvedValue(account({}))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Stop marking media as sensitive'
      })
    )
    await waitFor(() => expect(mockUnsensitive).toHaveBeenCalledWith('acct-1'))
  })

  it('names every state the account is in', async () => {
    mockGetAdminAccount.mockResolvedValue(
      account({
        suspended: true,
        silenced: true,
        sensitized: true,
        disabled: true,
        approved: false
      })
    )

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    await waitFor(() =>
      expect(screen.getByText('Suspended')).toBeInTheDocument()
    )
    for (const label of [
      'Suspended',
      'Silenced',
      'Media marked sensitive',
      'Disabled',
      'Pending'
    ]) {
      expect(screen.getByText(label, { selector: 'span' })).toBeInTheDocument()
    }
  })

  it('shows no state labels for an account in good standing', async () => {
    mockGetAdminAccount.mockResolvedValue(account({}))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    await screen.findByRole('button', { name: 'Suspend' })
    expect(screen.queryByText('Suspended')).not.toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
    expect(screen.getByText('@target moderation')).toBeInTheDocument()
  })

  it('waits behind a polite loading status, not text on screen', async () => {
    const pending = createDeferred<AdminAccount>()
    mockGetAdminAccount.mockReturnValue(pending.promise)

    const { container } = render(
      <ActorModerationPanel actorId="acct-1" username="target" />
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading moderation state'
    )
    expect(container.querySelector('[data-slot="skeleton-bar"]')).not.toBeNull()

    pending.resolve(account({}))
    expect(
      await screen.findByRole('button', { name: 'Suspend' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows a load failure as an alert whose Retry fetches again', async () => {
    mockGetAdminAccount.mockRejectedValueOnce(new Error('Network down'))
    mockGetAdminAccount.mockResolvedValueOnce(account({}))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Network down')
    // Every status is a card right above the actor's box, never inside it.
    expect(alert.closest('[data-slot=frame]')).toBeNull()
    expect(alert.nextElementSibling).toHaveAttribute('data-slot', 'frame')
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(
      await screen.findByRole('button', { name: 'Suspend' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockGetAdminAccount).toHaveBeenCalledTimes(2)
  })

  it('puts the actor summary and the actions in one box', async () => {
    mockGetAdminAccount.mockResolvedValue(account({}))

    render(
      <ActorModerationPanel actorId="acct-1" username="target">
        <p>Target actor</p>
      </ActorModerationPanel>
    )

    const suspend = await screen.findByRole('button', { name: 'Suspend' })
    const frame = screen.getByText('Target actor').closest('[data-slot=frame]')
    expect(frame).not.toBeNull()
    expect(frame).toContainElement(suspend)
  })

  it.each([
    [
      'loading',
      () => mockGetAdminAccount.mockReturnValue(new Promise(() => {})),
      async () => {
        await screen.findByText('Loading moderation state')
      }
    ],
    [
      'unavailable',
      () => mockGetAdminAccount.mockRejectedValue(new Error('Network down')),
      async () => {
        await screen.findByRole('alert')
      }
    ],
    [
      'removed',
      () => {
        mockGetAdminAccount.mockResolvedValue(account({ approved: false }))
        mockReject.mockResolvedValue(undefined)
      },
      async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Reject' }))
        confirmWith('Reject')
        await screen.findByText('Account rejected and removed.')
      }
    ]
  ])('keeps the actor summary in its box while %s', async (_, arrange, act) => {
    arrange()
    render(
      <ActorModerationPanel actorId="acct-1" username="target">
        <p>Target actor</p>
      </ActorModerationPanel>
    )
    await act()

    expect(
      screen.getByText('Target actor').closest('[data-slot=frame]')
    ).not.toBeNull()
  })

  it('keeps the same box from loading to loaded', async () => {
    mockGetAdminAccount.mockResolvedValue(account({}))

    render(
      <ActorModerationPanel actorId="acct-1" username="target">
        <p>Target actor</p>
      </ActorModerationPanel>
    )
    const loadingBox = screen
      .getByText('Target actor')
      .closest('[data-slot=frame]')
    await screen.findByRole('button', { name: 'Suspend' })

    expect(screen.getByText('Target actor').closest('[data-slot=frame]')).toBe(
      loadingBox
    )
  })

  it('keeps the actions and shows an alert when an action fails', async () => {
    mockGetAdminAccount.mockResolvedValue(account({ suspended: true }))
    mockUnsuspend.mockRejectedValue(new Error('Not allowed'))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Unsuspend' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Not allowed')
    expect(alert.closest('[data-slot=frame]')).toBeNull()
    expect(alert.nextElementSibling).toHaveAttribute('data-slot', 'frame')
    expect(screen.getByRole('button', { name: 'Unsuspend' })).toBeEnabled()
  })

  it('shows a refused confirmed action inside its question, which stays open', async () => {
    mockGetAdminAccount.mockResolvedValue(account({}))
    mockAction.mockRejectedValue(new Error('Not allowed'))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Silence' }))
    confirmWith('Silence')

    const dialog = screen.getByRole('dialog', { name: 'Silence @target?' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Not allowed'
    )
    expect(mockGetAdminAccount).toHaveBeenCalledTimes(1)
  })

  it('says the account is gone after rejecting it, without refetching', async () => {
    mockGetAdminAccount.mockResolvedValue(account({ approved: false }))
    mockReject.mockResolvedValue(undefined)

    render(<ActorModerationPanel actorId="acct-1" username="target" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }))
    confirmWith('Reject')

    const removed = (
      await screen.findByText('Account rejected and removed.')
    ).closest('[data-slot=alert]')
    expect(removed).not.toBeNull()
    expect(removed!.closest('[data-slot=frame]')).toBeNull()
    expect(removed!.nextElementSibling).toHaveAttribute('data-slot', 'frame')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(mockGetAdminAccount).toHaveBeenCalledTimes(1)
    // The Reject button went with the controls: focus lands on the notice.
    await waitFor(() =>
      expect(document.activeElement).toBe(removed!.parentElement)
    )
  })

  it('treats a local actor on a secondary domain as local (login actions shown)', async () => {
    // domain is non-null (secondary served domain) but role is set → local.
    mockGetAdminAccount.mockResolvedValue(account({ domain: 'second.example' }))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Disable login' })
      ).toBeInTheDocument()
    )
  })

  it('offers Approve/Reject for a pending local account', async () => {
    mockGetAdminAccount.mockResolvedValue(
      account({ domain: null, approved: false })
    )
    mockApprove.mockResolvedValue(account({ approved: true }))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)

    await waitFor(() => expect(screen.getByText('Pending')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(mockApprove).toHaveBeenCalledWith('acct-1'))

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(mockReject).not.toHaveBeenCalled()
    confirmWith('Reject')
    await waitFor(() => expect(mockReject).toHaveBeenCalledWith('acct-1'))
  })

  it.each([
    { label: 'Suspend', type: 'suspend' },
    { label: 'Silence', type: 'silence' },
    { label: 'Mark media as sensitive', type: 'sensitive' },
    { label: 'Disable login', type: 'disable' }
  ])(
    'asks, then routes $label through performAdminAccountAction',
    async ({ label, type }) => {
      mockGetAdminAccount.mockResolvedValue(account({ domain: null }))
      mockAction.mockResolvedValue(undefined)

      render(<ActorModerationPanel actorId="acct-1" username="target" />)

      await waitFor(() =>
        expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
      )
      fireEvent.click(screen.getByRole('button', { name: label }))
      expect(screen.getByRole('dialog')).toHaveAccessibleName(
        expect.stringContaining('@target')
      )
      expect(mockAction).not.toHaveBeenCalled()
      confirmWith(label)
      await waitFor(() =>
        expect(mockAction).toHaveBeenCalledWith({ id: 'acct-1', type })
      )
    }
  )

  it('asks for the username before deleting a suspended account', async () => {
    mockGetAdminAccount.mockResolvedValue(account({ suspended: true }))
    mockDelete.mockResolvedValue(account({ suspended: true }))

    render(<ActorModerationPanel actorId="acct-1" username="target" />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete permanently' })
    )

    // Cancelling does not call the API.
    confirmWith('Cancel')
    expect(mockDelete).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Delete @target permanently?'
    })
    const confirm = within(dialog).getByRole('button', {
      name: 'Delete permanently'
    })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Type target to confirm'), {
      target: { value: 'target' }
    })
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('acct-1'))
  })

  it('offers no restricting action on the admin’s own account, and says why', async () => {
    mockGetAdminAccount.mockResolvedValue(
      account({ suspended: true, approved: false })
    )

    render(
      <ActorModerationPanel actorId="acct-1" username="target" isOwnAccount />
    )

    expect(
      await screen.findByRole('button', { name: 'Unsuspend' })
    ).toBeInTheDocument()
    for (const name of [
      'Silence',
      'Mark media as sensitive',
      'Disable login',
      'Reject',
      'Delete permanently'
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.getByText(/This is your own account/)).toBeInTheDocument()
  })
})
