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
import { useRouter } from 'next/navigation'
import QRCode from 'qrcode'

import { authClient } from '@/lib/services/auth/auth-client'

import { TwoFactorManager } from './TwoFactorManager'

const mockRefresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: vi.fn()
}))

vi.mock('qrcode', () => ({
  __esModule: true,
  default: {
    toDataURL: vi.fn()
  }
}))

vi.mock('@/lib/services/auth/auth-client', () => ({
  authClient: {
    twoFactor: {
      enable: vi.fn(),
      disable: vi.fn(),
      generateBackupCodes: vi.fn(),
      verifyTotp: vi.fn()
    }
  }
}))

describe('TwoFactorManager', () => {
  const mockUseRouter = useRouter as jest.Mock
  const mockEnable = authClient.twoFactor.enable as jest.Mock
  const mockDisable = authClient.twoFactor.disable as jest.Mock
  const mockGenerateBackupCodes = authClient.twoFactor
    .generateBackupCodes as jest.Mock
  const mockVerifyTotp = authClient.twoFactor.verifyTotp as jest.Mock
  const mockToDataURL = QRCode.toDataURL as jest.Mock

  beforeEach(() => {
    mockRefresh.mockReset()
    mockEnable.mockReset()
    mockDisable.mockReset()
    mockGenerateBackupCodes.mockReset()
    mockVerifyTotp.mockReset()
    mockToDataURL.mockReset()
    mockToDataURL.mockResolvedValue('data:image/png;base64,qr')
    mockUseRouter.mockReturnValue({
      refresh: mockRefresh
    })
  })

  // Opens the password step under the "Authenticator app" row.
  const openStep = (name: 'Set up' | 'Turn off' | 'Generate new codes') =>
    fireEvent.click(screen.getByRole('button', { name }))

  it('shows one "Authenticator app" row with an Off badge and Set up', () => {
    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    const label = screen.getByText('Authenticator app')
    const row = label.closest('[data-slot="form-row"]') as HTMLElement
    expect(within(row).getByText('Off')).toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Set up' })
    ).toBeInTheDocument()
    // No password field until Set up is chosen.
    expect(screen.queryByLabelText('Current password')).toBeNull()
  })

  it('shows the on state as an On badge with Turn off, not an alert', () => {
    render(<TwoFactorManager enabled issuer="Activities" />)

    const row = screen
      .getByText('Authenticator app')
      .closest('[data-slot="form-row"]') as HTMLElement
    expect(within(row).getByText('On')).toBeInTheDocument()
    expect(
      within(row).getByRole('button', { name: 'Turn off' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
    expect(document.querySelector('[data-slot="alert"]')).toBeNull()
  })

  it('offers no Set up to an account without a password', () => {
    render(
      <TwoFactorManager
        enabled={false}
        issuer="Activities"
        hasPassword={false}
      />
    )

    expect(screen.getByText('Off')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
    expect(screen.getByText(/Set a password first/)).toBeInTheDocument()
  })

  it('does not announce the standing on/off state as an alert', () => {
    const { rerender } = render(
      <TwoFactorManager enabled={false} issuer="Activities" />
    )
    expect(screen.queryByRole('alert')).toBeNull()

    rerender(<TwoFactorManager enabled issuer="Activities" />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('asks for the current password when Continue is pressed without one', async () => {
    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText('Current password is required')
    ).toBeInTheDocument()
    expect(mockEnable).not.toHaveBeenCalled()
  })

  it('Cancel closes the password step', () => {
    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    expect(screen.getByLabelText('Current password')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Current password')).toBeNull()
    // The step's form is gone, so focus goes back to the row's action.
    expect(screen.getByRole('button', { name: 'Set up' })).toHaveFocus()
  })

  it('submits the setup password with Enter', async () => {
    mockEnable.mockResolvedValue({ data: undefined })
    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    const input = screen.getByLabelText('Current password')
    fireEvent.change(input, { target: { value: 'password' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)

    await waitFor(() => expect(mockEnable).toHaveBeenCalled())
  })

  it('starts setup and renders the authenticator QR data', async () => {
    mockEnable.mockResolvedValue({
      data: {
        method: 'totp',
        totpURI:
          'otpauth://totp/Activities:test@example.com?secret=SECRET123&issuer=Activities',
        backupCodes: ['backup-one', 'backup-two']
      }
    })

    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => {
      expect(mockEnable).toHaveBeenCalledWith({
        password: 'password',
        method: 'totp',
        issuer: 'Activities'
      })
    })

    expect(await screen.findByDisplayValue('SECRET123')).toBeInTheDocument()
    expect(screen.getByText('backup-one')).toBeInTheDocument()
    expect(mockToDataURL).toHaveBeenCalledWith(
      'otpauth://totp/Activities:test@example.com?secret=SECRET123&issuer=Activities',
      {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 192
      }
    )
  })

  it('verifies setup and refreshes account state', async () => {
    mockEnable.mockResolvedValue({
      data: {
        method: 'totp',
        totpURI:
          'otpauth://totp/Activities:test@example.com?secret=SECRET123&issuer=Activities',
        backupCodes: ['backup-after-verify']
      }
    })
    mockVerifyTotp.mockResolvedValue({ data: { token: 'token' } })

    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    // The code step replaced the form that had focus.
    expect(await screen.findByLabelText('Verification code')).toHaveFocus()
    fireEvent.change(screen.getByLabelText('Verification code'), {
      target: { value: '654321' }
    })
    // Enter in the code field submits the form.
    fireEvent.submit(
      screen
        .getByLabelText('Verification code')
        .closest('form') as HTMLFormElement
    )

    await waitFor(() => {
      expect(mockVerifyTotp).toHaveBeenCalledWith({ code: '654321' })
    })
    // Wait for the post-verify re-render before asserting on rendered text and
    // the refresh() call that follows setEnabled() in the same handler.
    expect(await screen.findByText('On')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Turn off' })).toHaveFocus()
    expect(mockRefresh).toHaveBeenCalled()
    expect(screen.getByText('Save your backup codes')).toBeInTheDocument()
    expect(screen.getByText('backup-after-verify')).toBeInTheDocument()
  })

  it.each([
    { description: 'returns the OTP method', data: { method: 'otp' } },
    { description: 'does not return setup data', data: undefined },
    {
      description: 'returns a TOTP response without a URI',
      data: { method: 'totp', backupCodes: [] }
    }
  ])('shows an error when setup response $description', async ({ data }) => {
    mockEnable.mockResolvedValue({ data })

    render(<TwoFactorManager enabled={false} issuer="Activities" />)

    openStep('Set up')
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText('Failed to start setup')).toBeInTheDocument()
    expect(screen.queryByLabelText('Verification code')).not.toBeInTheDocument()
  })

  it('disables 2FA after confirming the current password', async () => {
    mockDisable.mockResolvedValue({ data: { success: true } })

    render(<TwoFactorManager enabled={true} issuer="Activities" />)

    openStep('Turn off')
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))

    await waitFor(() => {
      expect(mockDisable).toHaveBeenCalledWith({ password: 'password' })
    })
    // The "2FA is off" label renders only after the awaited disable() resolves
    // and React re-renders; use findByText so the assertion waits for that
    // re-render instead of racing it.
    expect(await screen.findByText('Off')).toBeInTheDocument()
    expect(mockRefresh).toHaveBeenCalled()
  })

  it('generates and renders replacement backup codes', async () => {
    mockGenerateBackupCodes.mockResolvedValue({
      data: { backupCodes: ['new-backup-one', 'new-backup-two'] }
    })

    render(<TwoFactorManager enabled={true} issuer="Activities" />)

    openStep('Generate new codes')
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Generate codes' }))

    await waitFor(() => {
      expect(mockGenerateBackupCodes).toHaveBeenCalledWith({
        password: 'password'
      })
    })
    // Codes render after the awaited generateBackupCodes() resolves; wait for
    // that re-render rather than reading synchronously.
    expect(await screen.findByText('new-backup-one')).toBeInTheDocument()
    expect(screen.getByText('new-backup-two')).toBeInTheDocument()
    // Back on the button that opened the step, not on Turn off.
    expect(
      screen.getByRole('button', { name: 'Generate new codes' })
    ).toHaveFocus()
  })
})
