/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import * as client from '@/lib/client'

import { ChangePasswordForm } from './ChangePasswordForm'

vi.mock('@/lib/client', () => ({
  changeAccountPassword: vi.fn()
}))

const mockChangeAccountPassword = vi.mocked(client.changeAccountPassword)

describe('ChangePasswordForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the form with method="post" (defense-in-depth against a native GET submit)', () => {
    const { container } = render(<ChangePasswordForm />)

    const form = container.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveAttribute('method', 'post')
  })

  it('keeps Save disabled until a field is filled in', () => {
    render(<ChangePasswordForm />)

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'old-secret-123' }
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('validates password match before calling API', async () => {
    render(<ChangePasswordForm />)

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'old-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: 'new-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^confirm new password/i), {
      target: { value: 'different-password' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.getByText('New passwords do not match')).toBeInTheDocument()
    expect(mockChangeAccountPassword).not.toHaveBeenCalled()
  })

  it.each([
    ['short', 'Password must be at least 8 characters long'],
    ['x'.repeat(129), 'Password must be at most 128 characters long']
  ])('validates password length before calling API', (value, message) => {
    render(<ChangePasswordForm />)

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'old-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value }
    })
    fireEvent.change(screen.getByLabelText(/^confirm new password/i), {
      target: { value }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.getByText(message)).toBeInTheDocument()
    expect(mockChangeAccountPassword).not.toHaveBeenCalled()
  })

  it('successfully changes password and clears password inputs', async () => {
    mockChangeAccountPassword.mockResolvedValueOnce({
      success: true,
      message: 'Password changed successfully'
    })

    render(<ChangePasswordForm />)

    const currentInput = screen.getByLabelText(/^current password/i)
    const newInput = screen.getByLabelText(/^new password/i)
    const confirmInput = screen.getByLabelText(/^confirm new password/i)

    fireEvent.change(currentInput, { target: { value: 'old-secret-123' } })
    fireEvent.change(newInput, { target: { value: 'brand-new-secret-123' } })
    fireEvent.change(confirmInput, {
      target: { value: 'brand-new-secret-123' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(mockChangeAccountPassword).toHaveBeenCalledWith({
        currentPassword: 'old-secret-123',
        newPassword: 'brand-new-secret-123',
        signOutApps: true
      })
      expect(screen.getByText('Saved')).toBeInTheDocument()
    })

    expect(currentInput).toHaveValue('')
    expect(newInput).toHaveValue('')
    expect(confirmInput).toHaveValue('')
  })

  it('ticks "Sign out connected apps" by default', () => {
    render(<ChangePasswordForm />)

    expect(
      screen.getByRole('checkbox', { name: /sign out connected apps/i })
    ).toBeChecked()
    expect(
      screen.getByText(
        "Revokes access for apps you've authorized, such as mobile clients."
      )
    ).toBeInTheDocument()
  })

  it('sends signOutApps: false when the owner unticks the box', async () => {
    mockChangeAccountPassword.mockResolvedValueOnce({
      success: true,
      message: 'Password changed successfully'
    })

    render(<ChangePasswordForm />)

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'old-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: 'brand-new-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^confirm new password/i), {
      target: { value: 'brand-new-secret-123' }
    })
    fireEvent.click(
      screen.getByRole('checkbox', { name: /sign out connected apps/i })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(mockChangeAccountPassword).toHaveBeenCalledWith({
        currentPassword: 'old-secret-123',
        newPassword: 'brand-new-secret-123',
        signOutApps: false
      })
    })
  })

  it('displays API error when current password is incorrect and re-enables submit button', async () => {
    mockChangeAccountPassword.mockRejectedValueOnce(
      new Error('Current password is incorrect')
    )

    render(<ChangePasswordForm />)

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'wrong-pass' }
    })
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: 'brand-new-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^confirm new password/i), {
      target: { value: 'brand-new-secret-123' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(
        screen.getByText('Current password is incorrect')
      ).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('handles network or non-Error failure gracefully', async () => {
    mockChangeAccountPassword.mockRejectedValueOnce('network failure')

    render(<ChangePasswordForm />)

    fireEvent.change(screen.getByLabelText(/^current password/i), {
      target: { value: 'pass-12345' }
    })
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: 'brand-new-secret-123' }
    })
    fireEvent.change(screen.getByLabelText(/^confirm new password/i), {
      target: { value: 'brand-new-secret-123' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(
        screen.getByText('An error occurred. Please try again.')
      ).toBeInTheDocument()
    })
  })
})
