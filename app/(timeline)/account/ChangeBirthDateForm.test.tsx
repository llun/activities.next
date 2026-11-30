/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import * as client from '@/lib/client'

import { ChangeBirthDateForm } from './ChangeBirthDateForm'

vi.mock('@/lib/client', () => ({
  updateAccountBirthDate: vi.fn()
}))

const mockUpdateAccountBirthDate = vi.mocked(client.updateAccountBirthDate)

describe('ChangeBirthDateForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders a date input with method="post"', () => {
    const { container } = render(<ChangeBirthDateForm currentBirthDate="" />)

    const form = container.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveAttribute('method', 'post')
    expect(screen.getByLabelText('Birthdate')).toHaveAttribute('type', 'date')
  })

  it('keeps Save disabled until the date changes', () => {
    render(<ChangeBirthDateForm currentBirthDate="1990-02-28" />)

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '1991-03-01' }
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('submits the date and shows Saved', async () => {
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })

    render(<ChangeBirthDateForm currentBirthDate="" />)

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '1990-02-28' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(mockUpdateAccountBirthDate).toHaveBeenCalledWith({
        birthDate: '1990-02-28'
      })
      expect(screen.getByText('Saved')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('clears the date by submitting an empty value', async () => {
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })

    render(<ChangeBirthDateForm currentBirthDate="1990-02-28" />)

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdateAccountBirthDate).toHaveBeenCalledWith({ birthDate: '' })
    )
  })

  it('refuses a half-typed date instead of clearing the stored one', () => {
    render(<ChangeBirthDateForm currentBirthDate="1990-02-28" />)

    const input = screen.getByLabelText('Birthdate')
    // jsdom never sets badInput; a browser does while the date is incomplete.
    Object.defineProperty(input, 'validity', {
      configurable: true,
      value: { badInput: true }
    })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(
      screen.getByText('Enter a full date, or clear the field to remove it.')
    ).toBeInTheDocument()
    expect(mockUpdateAccountBirthDate).not.toHaveBeenCalled()
  })

  it('clears once a half-typed date is fully emptied without a change event', async () => {
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })
    render(<ChangeBirthDateForm currentBirthDate="1990-02-28" />)

    const input = screen.getByLabelText('Birthdate')
    Object.defineProperty(input, 'validity', {
      configurable: true,
      value: { badInput: true }
    })
    fireEvent.change(input, { target: { value: '' } })
    // Emptying the remaining segments keeps the value '': no change event.
    Object.defineProperty(input, 'validity', {
      configurable: true,
      value: { badInput: false }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdateAccountBirthDate).toHaveBeenCalledWith({ birthDate: '' })
    )
  })

  it('shows the API error and re-enables Save on failure', async () => {
    mockUpdateAccountBirthDate.mockRejectedValueOnce(
      new Error('Enter a real date between 1900 and today')
    )

    render(<ChangeBirthDateForm currentBirthDate="" />)

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '2999-01-01' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(
        screen.getByText('Enter a real date between 1900 and today')
      ).toBeInTheDocument()
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
})
