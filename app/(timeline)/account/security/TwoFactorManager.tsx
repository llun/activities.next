'use client'

import { Check, Copy, RefreshCw, ShieldCheck, ShieldOff } from 'lucide-react'
import { useRouter } from 'next/navigation'
import QRCode from 'qrcode'
import { FC, ReactNode, useEffect, useRef, useState } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { authClient } from '@/lib/services/auth/auth-client'
import { getAuthErrorMessage } from '@/lib/services/auth/getAuthErrorMessage'

interface Props {
  enabled: boolean
  // The TOTP issuer label (the visited domain's name, see toTotpIssuer).
  issuer: string
  // Setup, Turn off and new backup codes all confirm the current password, so
  // an account without one can't start setup (Password above offers to set one).
  hasPassword?: boolean
}

interface SetupState {
  totpURI: string
  backupCodes: string[]
  secret: string
}

const getSecretFromTotpURI = (totpURI: string): string => {
  try {
    return new URL(totpURI).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}

export const TwoFactorManager: FC<Props> = ({
  enabled: initialEnabled,
  issuer,
  hasPassword = true
}) => {
  const router = useRouter()
  const [enabled, setEnabled] = useState(initialEnabled)
  const [setup, setSetup] = useState<SetupState>()
  const [qrCodeUrl, setQrCodeUrl] = useState<string>()
  const [password, setPassword] = useState('')
  const [verificationCode, setVerificationCode] = useState('')
  const [disablePassword, setDisablePassword] = useState('')
  const [backupPassword, setBackupPassword] = useState('')
  const [newBackupCodes, setNewBackupCodes] = useState<string[]>([])
  const [loadingAction, setLoadingAction] = useState<
    'setup' | 'verify' | 'disable' | 'backup' | undefined
  >()
  const [error, setError] = useState<string>()
  const [success, setSuccess] = useState<string>()
  // Which password step is open under the "Authenticator app" row: starting
  // setup, turning it off, or replacing the backup codes. Each is its own form
  // so Enter submits it.
  const [step, setStep] = useState<'start' | 'disable' | 'backup'>()

  // Leaving a step swaps the whole form, removing the control that had
  // focus: focus goes back to the action that opened it (the summary row's,
  // or "Generate new codes" for the backup step).
  const statusActionRef = useRef<HTMLButtonElement>(null)
  const backupActionRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<'status' | 'backup' | null>(null)
  const leaveStep = () => {
    returnFocusRef.current = step === 'backup' ? 'backup' : 'status'
  }
  useEffect(() => {
    const target = returnFocusRef.current
    if (!target || setup || step) return
    returnFocusRef.current = null
    ;(target === 'backup'
      ? (backupActionRef.current ?? statusActionRef.current)
      : statusActionRef.current
    )?.focus()
  }, [setup, step])

  useEffect(() => {
    setEnabled(initialEnabled)
  }, [initialEnabled])

  useEffect(() => {
    if (!setup?.totpURI) {
      setQrCodeUrl(undefined)
      return
    }

    let active = true
    QRCode.toDataURL(setup.totpURI, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 192
    })
      .then((url) => {
        if (active) setQrCodeUrl(url)
      })
      .catch(() => {
        if (active) setQrCodeUrl(undefined)
      })

    return () => {
      active = false
    }
  }, [setup?.totpURI])

  const copyText = async (text: string, label: string) => {
    setError(undefined)
    setSuccess(undefined)
    try {
      await navigator.clipboard.writeText(text)
      setSuccess(`${label} copied`)
    } catch {
      setError(`Failed to copy ${label.toLowerCase()}`)
    }
  }

  const handleStartSetup = async (event?: React.FormEvent) => {
    event?.preventDefault()
    setError(undefined)
    setSuccess(undefined)
    setNewBackupCodes([])

    if (!password) {
      setError('Current password is required')
      return
    }

    setLoadingAction('setup')
    try {
      const result = await authClient.twoFactor.enable({
        password,
        method: 'totp',
        issuer
      })
      if (result.error) {
        setError(getAuthErrorMessage(result.error, 'Failed to start setup'))
        return
      }
      const data = result.data
      if (!data || data.method !== 'totp' || !data.totpURI) {
        setError('Failed to start setup')
        return
      }

      setSetup({
        totpURI: data.totpURI,
        backupCodes: data.backupCodes,
        secret: getSecretFromTotpURI(data.totpURI)
      })
      setPassword('')
      setStep(undefined)
      setSuccess('Scan the code and enter a verification code to finish setup')
    } catch {
      setError('Failed to start setup')
    } finally {
      setLoadingAction(undefined)
    }
  }

  const handleVerify = async (event?: React.FormEvent) => {
    event?.preventDefault()
    setError(undefined)
    setSuccess(undefined)

    if (!verificationCode.trim()) {
      setError('Verification code is required')
      return
    }

    setLoadingAction('verify')
    try {
      const result = await authClient.twoFactor.verifyTotp({
        code: verificationCode.trim()
      })
      if (result.error) {
        setError(getAuthErrorMessage(result.error, 'Invalid verification code'))
        return
      }

      const setupBackupCodes = setup?.backupCodes ?? []
      setEnabled(true)
      if (setupBackupCodes.length > 0) {
        setNewBackupCodes(setupBackupCodes)
      }
      leaveStep()
      setSetup(undefined)
      setPassword('')
      setVerificationCode('')
      setSuccess('Two-factor authentication is enabled')
      router.refresh()
    } catch {
      setError('Failed to verify code')
    } finally {
      setLoadingAction(undefined)
    }
  }

  const handleDisable = async (event?: React.FormEvent) => {
    event?.preventDefault()
    setError(undefined)
    setSuccess(undefined)

    if (!disablePassword) {
      setError('Current password is required')
      return
    }

    setLoadingAction('disable')
    try {
      const result = await authClient.twoFactor.disable({
        password: disablePassword
      })
      if (result.error) {
        setError(getAuthErrorMessage(result.error, 'Failed to disable 2FA'))
        return
      }

      setEnabled(false)
      leaveStep()
      setStep(undefined)
      setDisablePassword('')
      setNewBackupCodes([])
      setSuccess('Two-factor authentication is disabled')
      router.refresh()
    } catch {
      setError('Failed to disable 2FA')
    } finally {
      setLoadingAction(undefined)
    }
  }

  const handleGenerateBackupCodes = async (event?: React.FormEvent) => {
    event?.preventDefault()
    setError(undefined)
    setSuccess(undefined)

    if (!backupPassword) {
      setError('Current password is required')
      return
    }

    setLoadingAction('backup')
    try {
      const result = await authClient.twoFactor.generateBackupCodes({
        password: backupPassword
      })
      if (result.error) {
        setError(
          getAuthErrorMessage(result.error, 'Failed to generate backup codes')
        )
        return
      }

      setNewBackupCodes(result.data?.backupCodes ?? [])
      leaveStep()
      setStep(undefined)
      setBackupPassword('')
      setSuccess('New backup codes generated')
    } catch {
      setError('Failed to generate backup codes')
    } finally {
      setLoadingAction(undefined)
    }
  }

  const backupCodes = newBackupCodes.length
    ? newBackupCodes
    : (setup?.backupCodes ?? [])

  const codeGrid = (
    <div className="grid gap-2 sm:grid-cols-2">
      {backupCodes.map((code) => (
        <code
          key={code}
          className="rounded-md border bg-background px-3 py-2 text-sm"
        >
          {code}
        </code>
      ))}
    </div>
  )

  const copyCodesButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => copyText(backupCodes.join('\n'), 'Backup codes')}
    >
      <Copy />
      Copy
    </Button>
  )

  const cancelStep = () => {
    leaveStep()
    setStep(undefined)
    setError(undefined)
    setPassword('')
    setDisablePassword('')
    setBackupPassword('')
  }

  const cancelSetup = () => {
    leaveStep()
    setSetup(undefined)
    setVerificationCode('')
    setError(undefined)
    setSuccess(undefined)
  }

  const stepFooter = (submit: ReactNode) => (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={cancelStep}>
        Cancel
      </Button>
      {submit}
    </div>
  )

  // The one summary row: what the account has and the action that changes it.
  const statusRow = (
    <FormRow
      label="Authenticator app"
      hint={
        enabled
          ? 'Password sign-ins ask for a code from your app.'
          : hasPassword
            ? 'Add an authenticator app to protect password sign-ins.'
            : 'Set a password first: two-factor authentication protects password sign-ins.'
      }
    >
      {({ describedBy }) => (
        <div className="flex flex-wrap items-center gap-2">
          {enabled ? (
            <Badge tone="success">On</Badge>
          ) : (
            <Badge tone="gray">Off</Badge>
          )}
          {!setup && !step && (enabled || hasPassword) && (
            <Button
              ref={statusActionRef}
              type="button"
              variant="outline"
              size="sm"
              aria-describedby={describedBy}
              className={enabled ? 'text-destructive-text' : undefined}
              onClick={() => {
                setError(undefined)
                setSuccess(undefined)
                setStep(enabled ? 'disable' : 'start')
              }}
            >
              {enabled ? <ShieldOff /> : <ShieldCheck />}
              {enabled ? 'Turn off' : 'Set up'}
            </Button>
          )}
        </div>
      )}
    </FormRow>
  )

  const backupCodesRow = backupCodes.length > 0 && (
    <FormRow
      label="Save your backup codes"
      hint="They are shown once. Store them somewhere safe."
    >
      {({ describedBy, labelledBy }) => (
        <div
          role="group"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          className="space-y-2"
        >
          {codeGrid}
          {copyCodesButton}
        </div>
      )}
    </FormRow>
  )

  return (
    <>
      {error && <Alert title={error} />}
      {success && <Alert tone="success" title={success} />}

      {setup ? (
        <form onSubmit={handleVerify} method="post">
          <Frame
            form
            className="overflow-hidden"
            footer={
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={cancelSetup}>
                  Cancel
                </Button>
                <Button type="submit" disabled={loadingAction === 'verify'}>
                  <Check />
                  {loadingAction === 'verify' ? 'Verifying…' : 'Verify code'}
                </Button>
              </div>
            }
          >
            {statusRow}
            <FormRow
              label="QR code"
              hint="Scan this code with your authenticator app."
            >
              {({ describedBy, labelledBy }) => (
                <div
                  role="group"
                  aria-labelledby={labelledBy}
                  aria-describedby={describedBy}
                  className="flex size-52 items-center justify-center rounded-md border bg-white p-3"
                >
                  {qrCodeUrl ? (
                    <img
                      src={qrCodeUrl}
                      alt="Authenticator app QR code"
                      className="size-48"
                    />
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      QR unavailable
                    </span>
                  )}
                </div>
              )}
            </FormRow>
            <FormRow
              label="Manual setup key"
              htmlFor="twoFactorSetupKey"
              hint="Enter this key instead if you cannot scan the code."
            >
              {({ describedBy }) => (
                <div className="flex gap-2">
                  <Input
                    id="twoFactorSetupKey"
                    readOnly
                    aria-describedby={describedBy}
                    value={setup.secret || setup.totpURI}
                    className="font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Copy setup key"
                    onClick={() =>
                      copyText(setup.secret || setup.totpURI, 'Setup key')
                    }
                  >
                    <Copy />
                  </Button>
                </div>
              )}
            </FormRow>
            <FormRow
              label="Verification code"
              htmlFor="twoFactorCode"
              hint="Enter the code your app shows to finish setup."
            >
              {({ describedBy }) => (
                <Input
                  id="twoFactorCode"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  aria-describedby={describedBy}
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value)}
                  // The step after Continue: its form replaced the one that
                  // had focus.
                  autoFocus
                />
              )}
            </FormRow>
            {backupCodesRow}
          </Frame>
        </form>
      ) : step === 'start' ? (
        <form onSubmit={handleStartSetup} method="post">
          <Frame
            form
            footer={stepFooter(
              <Button type="submit" disabled={loadingAction === 'setup'}>
                {loadingAction === 'setup' ? 'Starting…' : 'Continue'}
              </Button>
            )}
          >
            {statusRow}
            <FormRow
              label="Current password"
              htmlFor="twoFactorPassword"
              hint="Confirms it is you before setup starts."
            >
              {({ describedBy }) => (
                <Input
                  id="twoFactorPassword"
                  type="password"
                  autoComplete="current-password"
                  aria-describedby={describedBy}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                />
              )}
            </FormRow>
          </Frame>
        </form>
      ) : step === 'disable' ? (
        <form onSubmit={handleDisable} method="post">
          <Frame
            form
            footer={stepFooter(
              <Button
                type="submit"
                variant="destructive"
                disabled={loadingAction === 'disable'}
              >
                <ShieldOff />
                {loadingAction === 'disable' ? 'Turning off…' : 'Turn off'}
              </Button>
            )}
          >
            {statusRow}
            <FormRow
              label="Current password"
              htmlFor="twoFactorDisablePassword"
              hint="Password sign-ins will no longer ask for a verification code."
            >
              {({ describedBy }) => (
                <Input
                  id="twoFactorDisablePassword"
                  type="password"
                  autoComplete="current-password"
                  aria-describedby={describedBy}
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  autoFocus
                />
              )}
            </FormRow>
          </Frame>
        </form>
      ) : step === 'backup' ? (
        <form onSubmit={handleGenerateBackupCodes} method="post">
          <Frame
            form
            footer={stepFooter(
              <Button type="submit" disabled={loadingAction === 'backup'}>
                <RefreshCw />
                {loadingAction === 'backup' ? 'Generating…' : 'Generate codes'}
              </Button>
            )}
          >
            {statusRow}
            <FormRow
              label="Current password"
              htmlFor="twoFactorBackupPassword"
              hint="Creating new backup codes invalidates the previous set."
            >
              {({ describedBy }) => (
                <Input
                  id="twoFactorBackupPassword"
                  type="password"
                  autoComplete="current-password"
                  aria-describedby={describedBy}
                  value={backupPassword}
                  onChange={(e) => setBackupPassword(e.target.value)}
                  autoFocus
                />
              )}
            </FormRow>
          </Frame>
        </form>
      ) : (
        <Frame form>
          {statusRow}
          {enabled && (
            <FormRow
              label="Backup codes"
              hint="Creating new backup codes invalidates the previous set."
            >
              {({ describedBy }) => (
                <Button
                  ref={backupActionRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-describedby={describedBy}
                  onClick={() => {
                    setError(undefined)
                    setSuccess(undefined)
                    setStep('backup')
                  }}
                >
                  <RefreshCw />
                  Generate new codes
                </Button>
              )}
            </FormRow>
          )}
          {enabled && backupCodesRow}
        </Frame>
      )}
    </>
  )
}
