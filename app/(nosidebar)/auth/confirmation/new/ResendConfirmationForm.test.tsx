/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { requestConfirmationEmail } from '@/lib/client'

import { ResendConfirmationForm } from './ResendConfirmationForm'

vi.mock('@/lib/client', () => ({
  requestConfirmationEmail: vi.fn()
}))

const fill = () => {
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'ana@example.com' }
  })
  fireEvent.submit(
    screen.getByRole('button', { name: 'Send confirmation email' })
  )
}

describe('ResendConfirmationForm', () => {
  // A block body: beforeEach runs a returned function as cleanup, and
  // mockReset returns the mock itself.
  beforeEach(() => {
    vi.mocked(requestConfirmationEmail).mockReset()
  })

  it('sends the address and shows the server answer', async () => {
    vi.mocked(requestConfirmationEmail).mockResolvedValue({
      message: 'If an account is waiting, we sent the email again.'
    })
    render(<ResendConfirmationForm />)
    expect(screen.getByLabelText('Email')).toHaveAttribute(
      'autocomplete',
      'email'
    )
    fill()

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(
      screen.getByText('If an account is waiting, we sent the email again.')
    ).toBeInTheDocument()
    expect(requestConfirmationEmail).toHaveBeenCalledWith({
      email: 'ana@example.com'
    })
  })

  it('asks for a link that comes back to the same page', async () => {
    vi.mocked(requestConfirmationEmail).mockResolvedValue({ message: 'Sent' })
    render(<ResendConfirmationForm returnPath="/@ada/1" />)
    fill()

    expect(await screen.findByText('Sent')).toBeInTheDocument()
    expect(requestConfirmationEmail).toHaveBeenCalledWith({
      email: 'ana@example.com',
      redirectBack: '/@ada/1'
    })
  })

  it('shows a failure as an alert', async () => {
    vi.mocked(requestConfirmationEmail).mockRejectedValue(
      new Error('Too many requests')
    )
    render(<ResendConfirmationForm />)
    fill()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests'
    )
    expect(
      screen.getByRole('button', { name: 'Send confirmation email' })
    ).toBeEnabled()
  })
})
