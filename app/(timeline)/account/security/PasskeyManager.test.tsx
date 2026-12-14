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

import { getPasskeys } from '@/lib/client'
import { authClient } from '@/lib/services/auth/auth-client'
import { createDeferred } from '@/lib/testing/deferred'

import { PasskeyManager } from './PasskeyManager'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('')
}))

vi.mock('@/lib/client', () => ({
  getPasskeys: vi.fn()
}))

vi.mock('@/lib/services/auth/auth-client', () => ({
  authClient: {
    passkey: {
      addPasskey: vi.fn(),
      deletePasskey: vi.fn()
    }
  }
}))

const mockGetPasskeys = getPasskeys as jest.Mock
const mockAddPasskey = authClient.passkey.addPasskey as jest.Mock
const mockDeletePasskey = authClient.passkey.deletePasskey as jest.Mock

const MULTI_DOMAINS = [
  { domain: 'llun.social', primary: true },
  { domain: 'llun.photos', primary: false }
]

describe('PasskeyManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders a domain pill and Primary badge per passkey when multi-domain', async () => {
    mockGetPasskeys.mockResolvedValue([
      {
        id: 'pk1',
        name: 'MacBook',
        domain: 'llun.social',
        deviceType: 'multiDevice',
        backedUp: true,
        createdAt: '2026-04-12T00:00:00.000Z',
        aaguid: null
      }
    ])

    render(
      <PasskeyManager
        domains={MULTI_DOMAINS}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    expect(await screen.findByText('MacBook')).toBeInTheDocument()
    expect(screen.getByText('llun.social')).toBeInTheDocument()
    expect(screen.getByText('Primary')).toBeInTheDocument()
  })

  it('renders a passkey whose createdAt is null without an added date', async () => {
    mockGetPasskeys.mockResolvedValue([
      {
        id: 'pk-null-date',
        name: 'Old key',
        domain: 'llun.social',
        deviceType: 'singleDevice',
        backedUp: false,
        createdAt: null,
        aaguid: null
      }
    ])

    render(
      <PasskeyManager
        domains={MULTI_DOMAINS}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    expect(await screen.findByText('Old key')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
    expect(screen.queryByText(/Added/)).not.toBeInTheDocument()
  })

  describe('removing a passkey', () => {
    const macbook = {
      id: 'pk1',
      name: 'MacBook',
      domain: 'llun.social',
      deviceType: 'multiDevice',
      backedUp: true,
      createdAt: '2026-04-12T00:00:00.000Z',
      aaguid: null
    }

    const openRemove = async () => {
      render(
        <PasskeyManager
          domains={MULTI_DOMAINS}
          currentDomain="llun.social"
          handlePrefix="anna"
        />
      )
      await screen.findByText('MacBook')
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
      return screen.getByRole('dialog', {
        name: 'Remove passkey “MacBook”?'
      })
    }

    it('asks first and removes only after confirming', async () => {
      mockGetPasskeys.mockResolvedValueOnce([macbook]).mockResolvedValue([])
      mockDeletePasskey.mockResolvedValue({ data: {} })

      const dialog = await openRemove()
      expect(dialog).toHaveAccessibleDescription(
        'You won’t be able to sign in with it on llun.social any more.'
      )
      expect(mockDeletePasskey).not.toHaveBeenCalled()

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Remove passkey' })
      )
      await waitFor(() =>
        expect(mockDeletePasskey).toHaveBeenCalledWith({ id: 'pk1' })
      )
      expect(await screen.findByText('Passkey removed')).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('keeps the passkey when cancelled', async () => {
      mockGetPasskeys.mockResolvedValue([macbook])

      const dialog = await openRemove()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

      expect(mockDeletePasskey).not.toHaveBeenCalled()
    })

    it('shows a refused removal inside the question', async () => {
      mockGetPasskeys.mockResolvedValue([macbook])
      mockDeletePasskey.mockRejectedValue(new Error('offline'))

      const dialog = await openRemove()
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Remove passkey' })
      )

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Failed to remove passkey. Please try again.'
      )
    })
  })

  it('shows the domain chooser in the add dialog when multi-domain', async () => {
    mockGetPasskeys.mockResolvedValue([])
    // Radix measures the radio's indicator; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )

    render(
      <PasskeyManager
        domains={MULTI_DOMAINS}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    await waitFor(() =>
      expect(screen.getByText('No passkeys registered yet')).toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))

    expect(await screen.findByText('Add a passkey')).toBeInTheDocument()
    expect(screen.getByText('Domain')).toBeInTheDocument()
    expect(screen.getByText('anna@llun.photos')).toBeInTheDocument()
    // The kit's radio cards: the current domain starts chosen.
    expect(screen.getByRole('radio', { name: /llun\.social/ })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: /llun\.photos/ }))
    expect(screen.getByRole('radio', { name: /llun\.photos/ })).toBeChecked()
    vi.unstubAllGlobals()
  })

  it('omits domain pills and the chooser for a single-domain instance', async () => {
    mockGetPasskeys.mockResolvedValue([
      {
        id: 'pk1',
        name: 'MacBook',
        domain: 'llun.social',
        deviceType: 'multiDevice',
        backedUp: true,
        createdAt: '2026-04-12T00:00:00.000Z',
        aaguid: null
      }
    ])

    render(
      <PasskeyManager
        domains={[{ domain: 'llun.social', primary: true }]}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    expect(await screen.findByText('MacBook')).toBeInTheDocument()
    // No domain pill / Primary badge in single-domain mode.
    expect(screen.queryByText('llun.social')).not.toBeInTheDocument()
    expect(screen.queryByText('Primary')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))
    expect(await screen.findByText('Add a passkey')).toBeInTheDocument()
    expect(screen.queryByText('Domain')).not.toBeInTheDocument()
  })

  it('shows a creation failure inside the still-open dialog', async () => {
    mockGetPasskeys.mockResolvedValue([])
    mockAddPasskey.mockResolvedValue({
      error: { message: 'Passkey already registered' }
    })

    render(
      <PasskeyManager
        domains={[{ domain: 'llun.social', primary: true }]}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    await waitFor(() =>
      expect(screen.getByText('No passkeys registered yet')).toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: /add passkey/i }))
    fireEvent.click(
      await screen.findByRole('button', { name: /create passkey/i })
    )

    // Error surfaces inside the still-open dialog (the page-level copy sits
    // behind the modal overlay).
    const dialog = await screen.findByRole('dialog')
    await waitFor(() =>
      expect(
        within(dialog).getByText('Passkey already registered')
      ).toBeInTheDocument()
    )
    expect(within(dialog).getByText('Add a passkey')).toBeInTheDocument()
  })

  it('has Add passkey in the header, disabled, while the list loads', async () => {
    const deferred = createDeferred<unknown[]>()
    mockGetPasskeys.mockReturnValue(deferred.promise)

    render(
      <PasskeyManager
        domains={[{ domain: 'llun.social', primary: true }]}
        currentDomain="llun.social"
        handlePrefix="anna"
      />
    )

    expect(screen.getByRole('button', { name: /add passkey/i })).toBeDisabled()

    deferred.resolve([])
    await waitFor(() =>
      expect(screen.getByText('No passkeys registered yet')).toBeInTheDocument()
    )
    // The empty state carries the one Add passkey action from here on.
    expect(screen.getByRole('button', { name: /add passkey/i })).toBeEnabled()
    expect(
      screen.getAllByRole('button', { name: /add passkey/i })
    ).toHaveLength(1)
  })
})
