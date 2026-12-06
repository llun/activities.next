/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  createHostedBlueskyAppPassword,
  revokeHostedBlueskyAppPassword
} from '@/lib/client'
import type { HostedBlueskyAppPassword } from '@/lib/utils/blueskyHosted'

import { HostedBlueskyAppPasswords } from './HostedBlueskyAppPasswords'

vi.mock('@/lib/client', () => ({
  createHostedBlueskyAppPassword: vi.fn(),
  revokeHostedBlueskyAppPassword: vi.fn()
}))

// Radix measures the switch's hidden form input with a ResizeObserver, which
// jsdom does not have.
beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const phone: HostedBlueskyAppPassword = {
  name: 'Phone',
  privileged: true,
  createdAt: Date.UTC(2026, 10, 1),
  lastUsedAt: null
}
const laptop: HostedBlueskyAppPassword = {
  name: 'Laptop',
  privileged: false,
  createdAt: Date.UTC(2026, 9, 1),
  lastUsedAt: Date.UTC(2026, 10, 20)
}

const created = {
  name: 'Tablet',
  password: 'abcd-efgh-ijkl-mnop',
  privileged: false,
  createdAt: Date.UTC(2026, 10, 28),
  pdsUrl: 'https://pds.example.com',
  handle: 'alice.pds.example.com'
}

const show = (
  appPasswords: HostedBlueskyAppPassword[] = [phone, laptop],
  hasPassword = true
) =>
  render(
    <HostedBlueskyAppPasswords
      initialAppPasswords={appPasswords}
      hasPassword={hasPassword}
    />
  )

describe('HostedBlueskyAppPasswords', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('lists each app password with its chip, dates and Revoke', () => {
    show()
    expect(screen.getByText('Phone')).toBeInTheDocument()
    expect(screen.getAllByText('Direct messages')).toHaveLength(1)
    expect(screen.getByText(/Never used/)).toBeInTheDocument()
    expect(screen.getByText(/Last used/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Revoke Phone' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Revoke Laptop' })
    ).toBeInTheDocument()
  })

  it('only lists and revokes while app sign-in is off', async () => {
    vi.mocked(revokeHostedBlueskyAppPassword).mockResolvedValue([laptop])
    render(
      <HostedBlueskyAppPasswords
        initialAppPasswords={[phone, laptop]}
        hasPassword
        canCreate={false}
      />
    )
    expect(
      screen.getByText(
        'Signing in from Bluesky apps is off on this server. You can still revoke these.'
      )
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Create app password' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Phone' }))
    await waitFor(() =>
      expect(screen.queryByText('Phone')).not.toBeInTheDocument()
    )
  })

  it('says when there are none yet', () => {
    show([])
    expect(screen.getByText('No app passwords yet.')).toBeInTheDocument()
  })

  it('revokes without asking for a password', async () => {
    vi.mocked(revokeHostedBlueskyAppPassword).mockResolvedValue([laptop])
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Phone' }))
    await waitFor(() =>
      expect(screen.queryByText('Phone')).not.toBeInTheDocument()
    )
    expect(revokeHostedBlueskyAppPassword).toHaveBeenCalledWith('Phone')
  })

  it('creates with the current password, direct messages off by default', async () => {
    vi.mocked(createHostedBlueskyAppPassword).mockResolvedValue(created)
    show()
    const create = screen.getByRole('button', { name: 'Create app password' })
    expect(
      screen.getByRole('switch', { name: 'Allow direct messages' })
    ).toHaveAttribute('aria-checked', 'false')
    expect(create).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: ' Tablet ' }
    })
    expect(create).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'secret' }
    })
    fireEvent.click(create)

    await waitFor(() =>
      expect(createHostedBlueskyAppPassword).toHaveBeenCalledWith({
        name: 'Tablet',
        privileged: false,
        currentPassword: 'secret'
      })
    )
  })

  it('asks no password of a profile without one', async () => {
    vi.mocked(createHostedBlueskyAppPassword).mockResolvedValue(created)
    show([], false)
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tablet' }
    })
    fireEvent.click(
      screen.getByRole('switch', { name: 'Allow direct messages' })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create app password' }))
    await waitFor(() =>
      expect(createHostedBlueskyAppPassword).toHaveBeenCalledWith({
        name: 'Tablet',
        privileged: true
      })
    )
  })

  it('shows the server’s refusal, such as the sign-in-again message', async () => {
    vi.mocked(createHostedBlueskyAppPassword).mockRejectedValue(
      new Error(
        'Sign out and sign in again with your passkey, then create the app password.'
      )
    )
    show([], false)
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tablet' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create app password' }))
    expect(
      await screen.findByText(
        'Sign out and sign in again with your passkey, then create the app password.'
      )
    ).toBeInTheDocument()
  })

  describe('shown-once panel', () => {
    const createOne = async () => {
      vi.mocked(createHostedBlueskyAppPassword).mockResolvedValue(created)
      show([], false)
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Tablet' }
      })
      fireEvent.click(
        screen.getByRole('button', { name: 'Create app password' })
      )
      await screen.findByText('App password created')
    }

    it('shows the hosting provider, username and password with the steps', async () => {
      await createOne()
      expect(screen.getByLabelText('Hosting provider')).toHaveValue(
        'https://pds.example.com'
      )
      expect(screen.getByLabelText('Username')).toHaveValue(
        '@alice.pds.example.com'
      )
      expect(screen.getByLabelText('App password')).toHaveValue(
        'abcd-efgh-ijkl-mnop'
      )
      expect(
        screen.getByText(
          /Tap Sign in\. Under Hosting provider, choose Custom and paste the address\. Enter the username and this app password\. Tap Next\./
        )
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          'This password is shown once. If you lose it, revoke it and create another.'
        )
      ).toBeInTheDocument()
    })

    it('hides the password until the eye shows it', async () => {
      await createOne()
      const field = screen.getByLabelText('App password')
      expect(field).toHaveAttribute('type', 'password')
      expect(screen.getByLabelText('Hosting provider')).toHaveAttribute(
        'type',
        'text'
      )
      fireEvent.click(screen.getByRole('button', { name: 'Show app password' }))
      expect(field).toHaveAttribute('type', 'text')
      fireEvent.click(screen.getByRole('button', { name: 'Hide app password' }))
      expect(field).toHaveAttribute('type', 'password')
    })

    it('copies the hidden password and says Copied on the button', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true
      })
      await createOne()
      fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[2])
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith('abcd-efgh-ijkl-mnop')
      )
      expect(
        await screen.findByRole('button', { name: 'Copied' })
      ).toBeInTheDocument()
      expect(screen.getByLabelText('App password')).toHaveAttribute(
        'type',
        'password'
      )
    })

    it('copies each value to the clipboard', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true
      })
      await createOne()
      fireEvent.click(screen.getByRole('button', { name: 'Show app password' }))
      const values = [
        'https://pds.example.com',
        '@alice.pds.example.com',
        'abcd-efgh-ijkl-mnop'
      ]
      for (const [index, value] of values.entries()) {
        fireEvent.click(screen.getAllByRole('button', { name: /^Cop/ })[index])
        await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(value))
      }
      expect(writeText).toHaveBeenCalledTimes(3)
    })

    it('shows a tick and Copied for two seconds and announces it', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
        configurable: true
      })
      await createOne()
      vi.useFakeTimers()
      try {
        await act(async () => {
          fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[1])
        })
        const copied = screen.getByRole('button', { name: 'Copied' })
        expect(copied.querySelector('svg')).not.toBeNull()
        const status = screen.getAllByRole('status')[1]
        expect(status).toHaveTextContent('Username copied')
        // announced to screen readers only
        expect(status).toHaveClass('sr-only')
        act(() => {
          vi.advanceTimersByTime(1999)
        })
        expect(screen.getByRole('button', { name: 'Copied' })).toBe(copied)
        act(() => {
          vi.advanceTimersByTime(1)
        })
        expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(3)
        expect(copied.querySelector('svg')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it('selects the text when the clipboard is unavailable', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true
      })
      await createOne()
      const field = screen.getByLabelText('App password') as HTMLInputElement
      fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[2])
      expect(
        await screen.findByText('Selected — copy it with your keyboard')
      ).toBeInTheDocument()
      // a browser will not copy out of a password box, so it is shown first
      expect(field).toHaveAttribute('type', 'text')
      expect(
        screen.getByText('Selected — copy it with your keyboard')
      ).not.toHaveClass('sr-only')
      await waitFor(() => expect(document.activeElement).toBe(field))
      expect(field.selectionStart).toBe(0)
      expect(field.selectionEnd).toBe(field.value.length)

      fireEvent.click(screen.getByRole('button', { name: 'Hide app password' }))
      expect(field).toHaveAttribute('type', 'password')
      expect(
        screen.queryByText('Selected — copy it with your keyboard')
      ).not.toBeInTheDocument()
    })

    it('goes back to the list with the new password in it on Done', async () => {
      await createOne()
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(screen.queryByText('App password created')).not.toBeInTheDocument()
      expect(screen.getByText('Tablet')).toBeInTheDocument()
      expect(
        screen.queryByDisplayValue('abcd-efgh-ijkl-mnop')
      ).not.toBeInTheDocument()
    })
  })
})
