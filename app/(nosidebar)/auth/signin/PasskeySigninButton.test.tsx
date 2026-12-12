/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { authClient } from '@/lib/services/auth/auth-client'

import { PasskeySigninButton } from './PasskeySigninButton'
import { EXPIRED_SIGN_IN_LINK_MESSAGE } from './signInErrorMessage'

const pushMock = vi.fn()
let currentSearchParams = new URLSearchParams('')

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => currentSearchParams
}))

vi.mock('@/lib/services/auth/auth-client', () => ({
  authClient: { signIn: { passkey: vi.fn() } }
}))

type WindowWithPasskey = {
  PublicKeyCredential?: unknown
}

const setPlatformAuthenticator = (resolver: () => Promise<boolean>): void => {
  ;(window as unknown as WindowWithPasskey).PublicKeyCredential = {
    isUserVerifyingPlatformAuthenticatorAvailable: resolver
  }
}

const clearWebAuthn = (): void => {
  delete (window as unknown as WindowWithPasskey).PublicKeyCredential
}

// Render inside act(async) so the mount effect's support-detection promise and
// the resulting state update flush before we assert.
const renderButton = async (
  props: { credentialEnabled?: boolean } = {}
): Promise<void> => {
  await act(async () => {
    render(<PasskeySigninButton {...props} />)
  })
}

const passkeyButton = () =>
  screen.queryByRole('button', { name: 'Sign in with a passkey' })

const unavailableNotice = () =>
  screen.queryByText(/passkeys aren't available in this browser/i)

describe('PasskeySigninButton', () => {
  afterEach(() => {
    clearWebAuthn()
    vi.clearAllMocks()
    currentSearchParams = new URLSearchParams('')
  })

  // With credential sign-in disabled the passkey button is the only way in. A
  // passkey on a roaming security key (USB/NFC/BLE) works without any platform
  // authenticator, so hiding the button there would lock its owner out.
  const platformAuthenticator = {
    available: () => setPlatformAuthenticator(() => Promise.resolve(true)),
    unavailable: () => setPlatformAuthenticator(() => Promise.resolve(false)),
    rejects: () =>
      setPlatformAuthenticator(() => Promise.reject(new Error('nope'))),
    noWebAuthn: () => clearWebAuthn()
  }

  it.each([
    {
      name: 'a platform authenticator is available',
      setup: platformAuthenticator.available,
      credentialEnabled: true,
      button: true,
      notice: false
    },
    {
      name: 'the WebAuthn API is absent (in-app browser)',
      setup: platformAuthenticator.noWebAuthn,
      credentialEnabled: true,
      button: false,
      notice: false
    },
    {
      name: 'no platform authenticator is available',
      setup: platformAuthenticator.unavailable,
      credentialEnabled: true,
      button: false,
      notice: false
    },
    {
      name: 'the availability check rejects',
      setup: platformAuthenticator.rejects,
      credentialEnabled: true,
      button: false,
      notice: false
    },
    {
      name: 'a roaming security key may exist and credential sign-in is disabled',
      setup: platformAuthenticator.unavailable,
      credentialEnabled: false,
      button: true,
      notice: false
    },
    {
      name: 'the platform check rejects and credential sign-in is disabled',
      setup: platformAuthenticator.rejects,
      credentialEnabled: false,
      button: true,
      notice: false
    },
    {
      name: 'the WebAuthn API is absent and credential sign-in is disabled',
      setup: platformAuthenticator.noWebAuthn,
      credentialEnabled: false,
      button: false,
      notice: true
    },
    {
      name: 'passkeys are supported even if credential sign-in is disabled',
      setup: platformAuthenticator.available,
      credentialEnabled: false,
      button: true,
      notice: false
    },
    {
      name: 'support is still being detected (no flash of the notice)',
      setup: () =>
        setPlatformAuthenticator(() => new Promise<boolean>(() => {})),
      credentialEnabled: false,
      button: false,
      notice: false
    }
  ])(
    'shows button=$button and notice=$notice when $name',
    async ({ setup, credentialEnabled, button, notice }) => {
      setup()
      await renderButton({ credentialEnabled })
      expect(Boolean(passkeyButton())).toBe(button)
      expect(Boolean(unavailableNotice())).toBe(notice)
    }
  )

  it('holds the button space while detecting, hidden from tab order and screen readers', async () => {
    setPlatformAuthenticator(() => new Promise<boolean>(() => {}))
    await renderButton({ credentialEnabled: true })

    expect(passkeyButton()).toBeNull()
    const placeholder = document.querySelector('[data-passkey-placeholder]')
    expect(placeholder).toHaveClass('invisible')
    expect(placeholder).toHaveAttribute('aria-hidden', 'true')
    expect(placeholder).toHaveAttribute('tabindex', '-1')
  })

  it('exposes the notice as a status live region so screen readers announce it when it appears', async () => {
    clearWebAuthn()
    await renderButton({ credentialEnabled: false })
    // The notice is injected after client detection, so it must be a live
    // region to be announced (WCAG 2.1 SC 4.1.3 Status Messages).
    expect(screen.getByRole('status')).toHaveTextContent(
      /passkeys aren't available in this browser/i
    )
  })

  it('announces a failed passkey sign-in as an alert', async () => {
    setPlatformAuthenticator(() => Promise.resolve(true))
    vi.mocked(authClient.signIn.passkey).mockRejectedValue(
      new Error('network down')
    )
    await renderButton()

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(passkeyButton() as HTMLElement)
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Passkey sign in failed. Please try again.'
    )
  })

  it('refreshes an expired sign-in link via OAuth authorize when passkey fails with invalid_signature', async () => {
    setPlatformAuthenticator(() => Promise.resolve(true))
    currentSearchParams = new URLSearchParams(
      'response_type=code&client_id=docs&redirect_uri=https%3A%2F%2Fdocs.example%2Fcb&sig=S&exp=1700000000'
    )
    vi.mocked(authClient.signIn.passkey).mockResolvedValue({
      data: null,
      error: { status: 400, error: 'invalid_signature' }
    } as never)
    await renderButton()

    await act(async () => {
      fireEvent.click(passkeyButton() as HTMLElement)
    })

    expect(pushMock).toHaveBeenCalledTimes(1)
    const pushedUrl = pushMock.mock.calls[0][0]
    expect(pushedUrl.startsWith('/oauth/authorize?')).toBe(true)
    expect(pushedUrl).toContain('link_refreshed=true')
    expect(pushedUrl).not.toContain('sig=')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows expired sign-in link message on invalid_signature when restart path cannot be resolved', async () => {
    setPlatformAuthenticator(() => Promise.resolve(true))
    currentSearchParams = new URLSearchParams('sig=S&response_type=code')
    vi.mocked(authClient.signIn.passkey).mockResolvedValue({
      data: null,
      error: { status: 400, error: 'invalid_signature' }
    } as never)
    await renderButton()

    await act(async () => {
      fireEvent.click(passkeyButton() as HTMLElement)
    })

    expect(pushMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      EXPIRED_SIGN_IN_LINK_MESSAGE
    )
  })
})
