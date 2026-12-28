'use client'

import { FC, FormEvent, useEffect, useRef, useState } from 'react'

import { getRemoteFollowUrl } from '@/lib/client'
import { SignInLink } from '@/lib/components/auth/SignInLink'
import { SignUpLink } from '@/lib/components/auth/SignUpLink'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Input } from '@/lib/components/ui/input'

const REMOTE_FOLLOW_ACCOUNT_KEY = 'activities.remote-follow-account'
const MAX_ACCOUNT_LENGTH = 320

const readRememberedAccount = () => {
  if (typeof window === 'undefined') return ''
  try {
    return window.localStorage.getItem(REMOTE_FOLLOW_ACCOUNT_KEY) ?? ''
  } catch {
    return ''
  }
}

const rememberAccount = (account: string) => {
  try {
    window.localStorage.setItem(REMOTE_FOLLOW_ACCOUNT_KEY, account)
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); remembering
    // the handle is a convenience, never a requirement.
  }
}

/** This server, for a visitor who has (or could make) an account here. */
export interface LocalSignIn {
  /** The server's name as the sign-in page shows it. */
  serviceName: string
  /** Whether it takes sign-ups, so Create account is offered. */
  signUpOpen: boolean
}

interface RemoteFollowDialogProps {
  targetHandle: string
  localSignIn?: LocalSignIn
}

/**
 * The logged-out Follow affordance: a visitor with an account on another
 * fediverse server types their own handle, and we send them to their home
 * server's remote-follow page with this account pre-filled.
 */
export const RemoteFollowDialog: FC<RemoteFollowDialogProps> = ({
  targetHandle,
  localSignIn
}) => {
  const [open, setOpen] = useState(false)
  const [account, setAccount] = useState(readRememberedAccount)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  // Identifies the one lookup whose result still matters. Closing the dialog
  // or starting another lookup bumps it, and a settling request compares the
  // token it captured before acting — so a result the visitor walked away from
  // can neither navigate them nor write an error into the dialog.
  //
  // This has to be a token rather than a boolean flag: the lookup can run for
  // as long as the outbound WebFinger timeout and it RESOLVES even when that
  // request fails (the route degrades to the conventional path), so an
  // abandoned attempt always settles into a usable URL later. A flag cleared
  // on open is un-set by the visitor simply reopening the dialog to retry,
  // which put the abandoned navigation right back.
  const attemptRef = useRef(0)
  const accountInputRef = useRef<HTMLInputElement>(null)

  // Leaving the page abandons the lookup too. Radix does not push a history
  // entry, so a browser or Android system Back unmounts this without ever
  // closing the dialog — an abandonment the visitor means exactly as much as
  // Escape, and the only one that could still navigate them.
  useEffect(
    () => () => {
      attemptRef.current += 1
    },
    []
  )

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      attemptRef.current += 1
      setError(null)
      setFieldError(null)
      setIsLoading(false)
    }
    setOpen(nextOpen)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setFieldError(null)

    const trimmedAccount = account.trim()
    if (!trimmedAccount || /\s/.test(trimmedAccount)) {
      setFieldError('Enter your address, for example username@mastodon.social')
      accountInputRef.current?.focus()
      return
    }

    const attempt = ++attemptRef.current
    setIsLoading(true)
    try {
      const url = await getRemoteFollowUrl({
        account: trimmedAccount,
        target: targetHandle
      })
      if (attempt !== attemptRef.current) return
      rememberAccount(trimmedAccount)
      window.location.assign(url)
    } catch (submitError) {
      if (attempt !== attemptRef.current) return
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'Unable to reach that server'
      )
      setIsLoading(false)
    }
  }

  return (
    <>
      <div className="flex-shrink-0">
        <Button type="button" onClick={() => handleOpenChange(true)}>
          Follow
        </Button>
      </div>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Follow @{targetHandle}</DialogTitle>
            <DialogDescription>
              To follow this account, sign in to your account on whatever
              fediverse server you use. Enter your address and we&apos;ll send
              you there.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-4">
              <FormRow
                stacked
                className="p-0"
                label="Your address"
                htmlFor="remote-follow-account"
              >
                <Input
                  id="remote-follow-account"
                  ref={accountInputRef}
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={MAX_ACCOUNT_LENGTH}
                  placeholder="E.g. username@mastodon.social"
                  value={account}
                  disabled={isLoading}
                  onChange={(event) => {
                    setAccount(event.target.value)
                    setFieldError(null)
                  }}
                  aria-invalid={fieldError ? true : undefined}
                  aria-describedby={
                    fieldError ? 'remote-follow-account-error' : undefined
                  }
                />
                {fieldError ? (
                  <p
                    id="remote-follow-account-error"
                    className="mt-1.5 text-xs text-destructive-text"
                  >
                    {fieldError}
                  </p>
                ) : null}
              </FormRow>
              {error ? <Alert title={error} /> : null}
              {localSignIn ? (
                // A visitor with an account here signs in and follows from
                // this page instead of going through another server.
                <p className="text-sm text-muted-foreground">
                  On {localSignIn.serviceName}?{' '}
                  <SignInLink className="text-primary-text hover:underline">
                    Sign in
                  </SignInLink>
                  {localSignIn.signUpOpen ? (
                    <>
                      {' · '}
                      <SignUpLink
                        prefetch={false}
                        className="text-primary-text hover:underline"
                      >
                        Create account
                      </SignUpLink>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
            <DialogFooter separated>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={isLoading}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isLoading || !account.trim()}>
                {isLoading ? 'Redirecting…' : 'Go'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
