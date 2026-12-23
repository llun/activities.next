/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { signUp } from '@/lib/client'

import { SignUpForm } from './SignUpForm'

const push = vi.fn()
const refresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh })
}))

vi.mock('@/lib/client', () => ({
  signUp: vi.fn()
}))

const renderForm = (
  agreement: { terms: boolean; privacy: boolean } | null = null
) =>
  render(
    <SignUpForm
      domain="run.example"
      displayName="Run Club"
      agreement={agreement}
    />
  )

const submit = () =>
  fireEvent.submit(screen.getByRole('button', { name: 'Create account' }))

describe('SignUpForm', () => {
  beforeEach(() => {
    // The radio buttons measure themselves.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    push.mockReset()
    refresh.mockReset()
    vi.mocked(signUp).mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('previews the handle the server creates', () => {
    renderForm()
    expect(screen.getByText('@name@run.example')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: ' Ana ' }
    })
    expect(screen.getByText('@ana@run.example')).toBeInTheDocument()
    // A leading @ is refused, not stripped, so it is not hidden here.
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: '@ana' }
    })
    expect(screen.getByText('@@ana@run.example')).toBeInTheDocument()
  })

  it('names each field for the browser and password managers', () => {
    renderForm()
    // Sign-in takes the email: it is the login name a password manager saves.
    const username = screen.getByLabelText('Username')
    expect(username).toHaveAttribute('autocomplete', 'off')
    expect(username).toBeRequired()
    expect(screen.getByLabelText(/Display name/)).toHaveAttribute(
      'autocomplete',
      'name'
    )
    expect(screen.getByLabelText(/Display name/)).not.toBeRequired()
    expect(screen.getByLabelText('Email')).toHaveAttribute(
      'autocomplete',
      'username'
    )
    const password = screen.getByLabelText('Password')
    expect(password).toHaveAttribute('autocomplete', 'new-password')
    expect(password).toHaveAttribute('minlength', '8')
    expect(password).toHaveAccessibleDescription('At least 8 characters.')
  })

  it('still posts to the accounts endpoint before it hydrates', () => {
    const { container } = renderForm()
    const form = container.querySelector('form')
    expect(form).toHaveAttribute('method', 'post')
    expect(form).toHaveAttribute('action', '/api/v1/accounts')
  })

  it('goes where the server sent it once the account is created', async () => {
    vi.mocked(signUp).mockResolvedValue({
      type: 'created',
      next: '/auth/signup/check-email'
    })
    renderForm()
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: 'ana' }
    })
    submit()

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith('/auth/signup/check-email')
    )
    const sent = vi.mocked(signUp).mock.calls[0][0]
    expect(sent.get('username')).toBe('ana')
  })

  it('shows each refusal under its field and focuses the first', async () => {
    vi.mocked(signUp).mockResolvedValue({
      type: 'invalid',
      fieldErrors: {
        email: 'An account already uses this email.',
        username: 'This username is taken. Try another one.'
      }
    })
    renderForm()
    const username = screen.getByLabelText('Username')
    // What a screen reader reads at the moment focus lands.
    let atFocus: string | null = null
    username.addEventListener('focus', () => {
      atFocus = `${username.getAttribute('aria-invalid')}|${username.getAttribute('aria-describedby')}`
    })
    submit()

    await waitFor(() => expect(username).toHaveFocus())
    expect(atFocus).toMatch(/^true\|.*-error/)
    expect(username).toHaveAttribute('aria-invalid', 'true')
    expect(username).toHaveAccessibleDescription(
      expect.stringContaining('This username is taken. Try another one.')
    )
    const email = screen.getByLabelText('Email')
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription(
      'An account already uses this email.'
    )
    expect(push).not.toHaveBeenCalled()

    // Editing a field clears its own error only.
    fireEvent.change(email, { target: { value: 'ana@example.com' } })
    expect(email).not.toHaveAttribute('aria-invalid')
    expect(username).toHaveAttribute('aria-invalid', 'true')
  })

  it('ties the agreement error to the checkbox', async () => {
    vi.mocked(signUp).mockResolvedValue({
      type: 'invalid',
      fieldErrors: { agreement: 'Agree to the terms to sign up.' }
    })
    renderForm({ terms: true, privacy: false })
    submit()

    const checkbox = await screen.findByRole('checkbox', {
      name: 'I agree to the terms of service of Run Club.'
    })
    await waitFor(() => expect(checkbox).toHaveFocus())
    expect(checkbox).toHaveAccessibleDescription(
      'Agree to the terms to sign up.'
    )
  })

  it('says so and reloads when the server asks for terms the page did not show', async () => {
    vi.mocked(signUp).mockResolvedValue({
      type: 'invalid',
      fieldErrors: { agreement: 'Agree to the terms to sign up.' }
    })
    renderForm(null)
    submit()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This server now asks you to agree to its terms.'
    )
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
  })

  it('shows a request failure as an alert and lets the person retry', async () => {
    vi.mocked(signUp).mockRejectedValue(new Error('Registration is closed'))
    renderForm()
    submit()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Registration is closed'
    )
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
  })

  describe('where an account has to be paid for', () => {
    const renderPaidForm = (hasPrices = true) =>
      render(
        <SignUpForm
          domain="paid.example"
          displayName="Paid"
          agreement={null}
          payment={{
            prices: hasPrices
              ? {
                  month: { amount: 100, currency: 'USD' },
                  year: { amount: 1200, currency: 'USD' }
                }
              : null
          }}
        />
      )

    it('sends how to pay and says what the next page asks for', async () => {
      vi.mocked(signUp).mockResolvedValue({ type: 'created', next: '/next' })
      renderPaidForm()
      expect(screen.getByRole('radio', { name: /\$12 a year/ })).toBeChecked()
      expect(screen.getByText(/You pay \$12 on the next page/)).toBeVisible()

      fireEvent.click(screen.getByRole('radio', { name: /\$1 a month/ }))
      expect(screen.getByText(/You pay \$1 on the next page/)).toBeVisible()
      submit()
      await waitFor(() => expect(push).toHaveBeenCalledWith('/next'))
      const sent = vi.mocked(signUp).mock.calls[0][0]
      expect(sent.get('billing_interval')).toBe('month')
    })

    it('still asks when Stripe does not say what it costs', () => {
      renderPaidForm(false)
      expect(screen.getByRole('radio', { name: /Every year/ })).toBeChecked()
      expect(screen.getByText(/You pay on the next page/)).toBeVisible()
    })
  })
})
