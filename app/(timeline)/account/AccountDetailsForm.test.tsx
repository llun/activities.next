/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import * as client from '@/lib/client'

import { AccountDetailsForm } from './AccountDetailsForm'

vi.mock('@/lib/client', () => ({
  updateAccountName: vi.fn(),
  updateAccountBirthDate: vi.fn()
}))

const mockUpdateAccountName = vi.mocked(client.updateAccountName)
const mockUpdateAccountBirthDate = vi.mocked(client.updateAccountBirthDate)

describe('AccountDetailsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the form with method="post" so the named input is never GET-serialized into the URL', () => {
    const { container } = render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    const form = container.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveAttribute('method', 'post')
  })

  it('keeps Save disabled until the name changes', () => {
    render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Augusta Ada King' }
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('submits name update successfully and shows Saved, clean again', async () => {
    mockUpdateAccountName.mockResolvedValueOnce({ success: true })

    render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Augusta Ada King' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(mockUpdateAccountName).toHaveBeenCalledWith({
        name: 'Augusta Ada King'
      })
      expect(screen.getByText('Saved')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('submits from the keyboard with Enter in the field', async () => {
    mockUpdateAccountName.mockResolvedValueOnce({ success: true })

    const { container } = render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Ada King' }
    })
    fireEvent.submit(container.querySelector('form') as HTMLFormElement)

    await waitFor(() =>
      expect(mockUpdateAccountName).toHaveBeenCalledWith({ name: 'Ada King' })
    )
  })

  it('displays API error and re-enables Save on failure', async () => {
    mockUpdateAccountName.mockRejectedValueOnce(new Error('Invalid name'))

    render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Bad Name' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(screen.getByText('Invalid name')).toBeInTheDocument()
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('handles network or non-Error failures with fallback error', async () => {
    mockUpdateAccountName.mockRejectedValueOnce('Network failure')

    render(
      <AccountDetailsForm currentName="Ada Lovelace" currentBirthDate="" />
    )

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Someone Else' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(
        screen.getByText('An error occurred. Please try again.')
      ).toBeInTheDocument()
    })
  })

  it('renders a date input with method="post"', () => {
    const { container } = render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="" />
    )

    const form = container.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveAttribute('method', 'post')
    expect(screen.getByLabelText('Birthdate')).toHaveAttribute('type', 'date')
  })

  it('keeps Save disabled until the date changes', () => {
    render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="1990-02-28" />
    )

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '1991-03-01' }
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('submits the date and shows Saved', async () => {
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })

    render(<AccountDetailsForm currentName="Ada" currentBirthDate="" />)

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

    render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="1990-02-28" />
    )

    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockUpdateAccountBirthDate).toHaveBeenCalledWith({ birthDate: '' })
    )
  })

  it('refuses a half-typed date instead of clearing the stored one', () => {
    render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="1990-02-28" />
    )

    const input = screen.getByLabelText('Birthdate')
    // jsdom never sets badInput; a browser does while the date is incomplete.
    Object.defineProperty(input, 'validity', {
      configurable: true,
      value: { badInput: true }
    })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // Announced, since Enter in the field leaves focus where it was.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a full date, or clear the field to remove it.'
    )
    expect(mockUpdateAccountBirthDate).not.toHaveBeenCalled()
  })

  it('clears once a half-typed date is fully emptied without a change event', async () => {
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })
    render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="1990-02-28" />
    )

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

    render(<AccountDetailsForm currentName="Ada" currentBirthDate="" />)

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

  it('saves both fields under one Save, sending only what changed', async () => {
    mockUpdateAccountName.mockResolvedValueOnce({ success: true })
    mockUpdateAccountBirthDate.mockResolvedValueOnce({ success: true })

    render(<AccountDetailsForm currentName="Ada" currentBirthDate="" />)

    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Ada King' }
    })
    fireEvent.change(screen.getByLabelText('Birthdate'), {
      target: { value: '1990-02-28' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
    expect(mockUpdateAccountName).toHaveBeenCalledWith({ name: 'Ada King' })
    expect(mockUpdateAccountBirthDate).toHaveBeenCalledWith({
      birthDate: '1990-02-28'
    })
  })

  it('leaves the birthdate alone when only the name changed', async () => {
    mockUpdateAccountName.mockResolvedValueOnce({ success: true })

    render(
      <AccountDetailsForm currentName="Ada" currentBirthDate="1990-02-28" />
    )

    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Ada King' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
    expect(mockUpdateAccountBirthDate).not.toHaveBeenCalled()
  })
})
