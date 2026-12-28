/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRouter, useSearchParams } from 'next/navigation'

import { authClient } from '@/lib/services/auth/auth-client'
import { createDeferred } from '@/lib/testing/deferred'

import { CredentialForm } from './CredentialForm'
import { EXPIRED_SIGN_IN_LINK_MESSAGE } from './signInErrorMessage'

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  useSearchParams: vi.fn()
}))

vi.mock('@/lib/services/auth/auth-client', () => ({
  authClient: {
    signIn: {
      email: vi.fn()
    }
  }
}))

const push = vi.fn()

const setSearchParams = (query: string) =>
  vi
    .mocked(useSearchParams)
    .mockReturnValue(
      new URLSearchParams(query) as unknown as ReturnType<
        typeof useSearchParams
      >
    )

const signIn = async (email: string, password: string) => {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: password }
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
  })
}

describe('CredentialForm', () => {
  beforeEach(() => {
    push.mockReset()
    vi.mocked(useRouter).mockReturnValue({
      push
    } as unknown as ReturnType<typeof useRouter>)
    setSearchParams('')
    vi.mocked(authClient.signIn.email).mockReset()
  })

  it('submits with method="post" so credentials never land in the URL query string', () => {
    // A method-less <form> defaults to GET, which serializes the email and
    // password into the URL if the form is submitted before hydration or with
    // JS disabled. Forcing POST keeps them in the request body in every case.
    render(<CredentialForm />)

    const form = screen
      .getByRole('button', { name: /sign in/i })
      .closest('form')
    expect(form).not.toBeNull()
    expect(form).toHaveAttribute('method', 'post')
  })

  it('labels the submit button "Sign in" and fills from saved logins', () => {
    render(<CredentialForm />)

    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    expect(screen.getByLabelText('Email')).toHaveAttribute(
      'autocomplete',
      'username'
    )
    expect(screen.getByLabelText('Password')).toHaveAttribute(
      'autocomplete',
      'current-password'
    )
  })

  it('signs in with the lower-cased email and goes home', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: {},
      error: null
    } as never)
    render(<CredentialForm />)

    // jsdom already strips surrounding whitespace from type="email" values,
    // so trimming cannot be observed here.
    await signIn('Me@Example.COM', 'hunter2')

    expect(authClient.signIn.email).toHaveBeenCalledWith({
      email: 'me@example.com',
      password: 'hunter2'
    })
    expect(push).toHaveBeenCalledWith('/')
  })

  it('returns to a safe redirectBack path after signing in', async () => {
    setSearchParams('redirectBack=%2Fsettings%2Faccount')
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: {},
      error: null
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'hunter2')

    expect(push).toHaveBeenCalledWith('/settings/account')
  })

  it('continues to two-factor verification, carrying the redirect target', async () => {
    setSearchParams('redirectBack=%2Fsettings%2Faccount')
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: { twoFactorRedirect: true },
      error: null
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'hunter2')

    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith(
      '/auth/two-factor?redirectBack=%2Fsettings%2Faccount'
    )
  })

  it.each([
    ['', 'hunter2', 'Email is required'],
    ['me@example.com', '', 'Password is required']
  ])(
    'blocks a submit with email %j and password %j',
    async (email, password, message) => {
      render(<CredentialForm />)

      await signIn(email, password)

      expect(screen.getByText(message)).toBeInTheDocument()
      expect(authClient.signIn.email).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled()
    }
  )

  it('shows the server’s message when sign-in is rejected', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: 'Invalid email or password' }
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'wrong')

    expect(screen.getByText('Invalid email or password')).toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled()
  })

  it('offers to send the confirmation again when the email is not confirmed', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' }
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'right')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Confirm your email first')
    expect(screen.getByRole('link', { name: 'send it again' })).toHaveAttribute(
      'href',
      '/auth/confirmation/new'
    )
    expect(screen.queryByText('Email not verified')).not.toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
  })

  it('asks for a confirmation link that comes back to the same page', async () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams({ redirectBack: '/@ada/1' }) as unknown as ReturnType<
        typeof useSearchParams
      >
    )
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' }
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'right')

    expect(
      await screen.findByRole('link', { name: 'send it again' })
    ).toHaveAttribute(
      'href',
      '/auth/confirmation/new?redirectBack=%2F%40ada%2F1'
    )
  })

  it('drops the confirmation alert when a later try fails for another reason', async () => {
    vi.mocked(authClient.signIn.email)
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' }
      } as never)
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: 'INVALID_EMAIL_OR_PASSWORD',
          message: 'Invalid email or password'
        }
      } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'right')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Confirm your email first'
    )

    await signIn('other@example.com', 'wrong')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid email or password'
    )
    expect(
      screen.queryByRole('link', { name: 'send it again' })
    ).not.toBeInTheDocument()
  })

  it('falls back to a generic message when the rejection has none', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: '' }
    } as never)
    render(<CredentialForm />)

    await signIn('me@example.com', 'wrong')

    expect(screen.getByText('Sign in failed')).toBeInTheDocument()
  })

  it('shows a retry message when the request throws', async () => {
    vi.mocked(authClient.signIn.email).mockRejectedValue(
      new Error('network down')
    )
    render(<CredentialForm />)

    await signIn('me@example.com', 'hunter2')

    expect(
      screen.getByText('Sign in failed. Please try again.')
    ).toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled()
  })

  it('disables the button while signing in and clears an earlier error', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValueOnce({
      data: null,
      error: { message: 'Invalid email or password' }
    } as never)
    render(<CredentialForm />)
    await signIn('me@example.com', 'wrong')
    expect(screen.getByText('Invalid email or password')).toBeInTheDocument()

    const pending = createDeferred<unknown>()
    vi.mocked(authClient.signIn.email).mockReturnValueOnce(
      pending.promise as never
    )
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    expect(screen.getByRole('button', { name: 'Signing in…' })).toBeDisabled()
    expect(
      screen.queryByText('Invalid email or password')
    ).not.toBeInTheDocument()

    await act(async () => {
      pending.resolve({ data: {}, error: null })
    })
    expect(push).toHaveBeenCalledWith('/')
  })

  it('announces a failed sign-in as an alert', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: 'Invalid email or password' }
    } as never)
    render(<CredentialForm />)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await signIn('me@example.com', 'wrong')

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Invalid email or password'
    )
    expect(push).not.toHaveBeenCalled()
  })

  it('marks a missing field inline, without an alert, and clears it on the next try', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: {},
      error: null
    } as never)
    render(<CredentialForm />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    })

    const email = screen.getByLabelText('Email')
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription('Email is required')
    expect(email).toHaveFocus()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(authClient.signIn.email).not.toHaveBeenCalled()

    // A second empty submit moves focus back to the invalid input.
    const submit = screen.getByRole('button', { name: /sign in/i })
    submit.focus()
    await act(async () => {
      fireEvent.click(submit)
    })
    expect(email).toHaveFocus()

    await signIn('me@example.com', 'hunter2')
    expect(email).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText('Email is required')).not.toBeInTheDocument()
  })

  it('marks a missing password on the password field and clears it when it is edited', async () => {
    render(<CredentialForm />)

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'me@example.com' }
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    })

    const password = screen.getByLabelText('Password')
    expect(password).toHaveAttribute('aria-invalid', 'true')
    expect(password).toHaveAccessibleDescription('Password is required')
    expect(password).toHaveFocus()
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid')

    fireEvent.change(password, { target: { value: 'h' } })
    expect(password).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText('Password is required')).not.toBeInTheDocument()
  })

  it('refreshes an expired sign-in link via OAuth authorize when signature is invalid', async () => {
    setSearchParams(
      'response_type=code&client_id=docs&redirect_uri=https%3A%2F%2Fdocs.example%2Fcb&sig=S&exp=1700000000'
    )
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { status: 400, error: 'invalid_signature' }
    } as never)
    render(<CredentialForm />)
    await signIn('me@example.com', 'hunter2')

    expect(push).toHaveBeenCalledTimes(1)
    const pushedUrl = push.mock.calls[0][0]
    expect(pushedUrl.startsWith('/oauth/authorize?')).toBe(true)
    expect(pushedUrl).toContain('link_refreshed=true')
    expect(pushedUrl).not.toContain('sig=')
    expect(pushedUrl).not.toContain('hunter2')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows expired sign-in link message on invalid_signature when restart path cannot be resolved', async () => {
    setSearchParams('sig=S&response_type=code')
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { status: 400, error: 'invalid_signature' }
    } as never)
    render(<CredentialForm />)
    await signIn('me@example.com', 'hunter2')

    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      EXPIRED_SIGN_IN_LINK_MESSAGE
    )
  })

  it('displays message from server when error includes message', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: 'Account locked' }
    } as never)
    render(<CredentialForm />)
    await signIn('me@example.com', 'hunter2')

    expect(screen.getByRole('alert')).toHaveTextContent('Account locked')
  })

  it('displays fallback error message for unknown error', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: {}
    } as never)
    render(<CredentialForm />)
    await signIn('me@example.com', 'hunter2')

    expect(screen.getByRole('alert')).toHaveTextContent('Sign in failed')
  })

  it('renders notice prop and replaces it with error when error occurs', async () => {
    vi.mocked(authClient.signIn.email).mockResolvedValue({
      data: null,
      error: { message: 'Invalid password' }
    } as never)
    render(
      <CredentialForm notice={<div data-testid="test-notice">A notice</div>} />
    )
    expect(screen.getByTestId('test-notice')).toBeInTheDocument()

    await signIn('me@example.com', 'wrong')

    expect(screen.queryByTestId('test-notice')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid password')
  })
})
