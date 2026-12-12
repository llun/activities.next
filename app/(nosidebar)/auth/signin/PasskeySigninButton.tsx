'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { FC, useEffect, useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { authClient } from '@/lib/services/auth/auth-client'

import { passkeyErrorMessage } from './passkeyErrorMessage'
import {
  isPlatformPasskeyAvailable,
  isWebAuthnAvailable
} from './passkeySupport'
import {
  resolveSignInRedirect,
  resolveSignInRestartPath
} from './resolveSignInRedirect'
import {
  EXPIRED_SIGN_IN_LINK_MESSAGE,
  isInvalidSignatureError
} from './signInErrorMessage'

interface PasskeySigninButtonProps {
  /**
   * Whether credential (email/password) sign-in is available on this instance.
   * When it is, an environment with no platform authenticator simply hides the
   * button (the visitor signs in with credentials instead). When it is NOT,
   * passkeys are the only way in, so the button shows wherever WebAuthn exists
   * (a roaming security key may be the visitor's only passkey), and an
   * environment without WebAuthn shows a short "unavailable" notice rather
   * than a blank sign-in card. Defaults to true.
   */
  credentialEnabled?: boolean
}

const PASSKEY_LABEL = 'Sign in with a passkey'

export const PasskeySigninButton: FC<PasskeySigninButtonProps> = ({
  credentialEnabled = true
}) => {
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  // `null` while we're still feature-detecting; `true`/`false` once resolved.
  // Starting at `null` keeps SSR and the first client render identical (both
  // render nothing), so there's no hydration mismatch — and no flash of the
  // "unavailable" notice on browsers that do support passkeys. In-app browsers
  // that can't use passkeys (iOS WKWebView, the Schrift login dialog, …) resolve
  // to `false`.
  const [supported, setSupported] = useState<boolean | null>(null)
  const searchParams = useSearchParams()
  const router = useRouter()

  useEffect(() => {
    let active = true
    isPlatformPasskeyAvailable().then((available) => {
      if (!active) return
      // The platform check only sees built-in authenticators. When credential
      // sign-in is disabled passkeys are the only way in, so a visitor whose
      // passkey is a roaming security key must still get the button wherever
      // WebAuthn exists — hiding it would lock them out.
      setSupported(available || (!credentialEnabled && isWebAuthnAvailable()))
    })
    return () => {
      active = false
    }
  }, [credentialEnabled])

  const handlePasskeySignin = async () => {
    setError(undefined)
    setLoading(true)
    const redirectBack = resolveSignInRedirect(searchParams)
    try {
      const result = await authClient.signIn.passkey({ autoFill: false })
      if (!result || result.error) {
        if (isInvalidSignatureError(result?.error)) {
          const restartPath = resolveSignInRestartPath(searchParams)
          if (restartPath) {
            setLoading(false)
            router.push(`${restartPath}&link_refreshed=true`)
            return
          }
          setError(EXPIRED_SIGN_IN_LINK_MESSAGE)
          setLoading(false)
          return
        }
        const code = (result?.error as { code?: string } | undefined)?.code
        const message = passkeyErrorMessage(code)
        if (message) setError(message)
        setLoading(false)
        return
      }
      setLoading(false)
      router.push(redirectBack)
    } catch {
      setError('Passkey sign in failed. Please try again.')
      setLoading(false)
    }
  }

  // Still feature-detecting. Most browsers support passkeys, so hold the
  // button's space with an invisible copy rather than let the lines under it
  // jump down when detection finishes. `invisible` keeps it out of the tab
  // order and the accessibility tree.
  if (supported === null) {
    if (!credentialEnabled) return null
    return (
      <Button
        type="button"
        variant="outline"
        className="invisible w-full"
        aria-hidden
        tabIndex={-1}
        data-passkey-placeholder=""
      >
        {PASSKEY_LABEL}
      </Button>
    )
  }

  // Passkeys can't be used in this browser. If credential sign-in is available
  // the visitor still has a way in, so just hide the button; otherwise passkeys
  // were the only method, so explain the situation instead of a blank card.
  if (!supported) {
    if (credentialEnabled) return null
    return (
      // The notice is injected after client-side detection, so it is a polite
      // live region (the info `Alert` is a `status`): otherwise assistive tech
      // never announces the only content telling the visitor they can't sign in
      // here (WCAG 2.1 SC 4.1.3).
      <Alert tone="info" title="Passkeys aren't available in this browser">
        Signing in isn&apos;t available here.
      </Alert>
    )
  }

  return (
    <div className="space-y-3">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={handlePasskeySignin}
        disabled={loading}
      >
        {loading ? 'Signing in…' : PASSKEY_LABEL}
      </Button>
      {error && <Alert title={error} />}
    </div>
  )
}
