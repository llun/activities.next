'use client'

import Link from 'next/link'
import { FC, ReactNode, useActionState, useEffect, useRef } from 'react'

import {
  AuthCardActions,
  AuthCardBody,
  AuthCardFooter,
  BackToSignInButton
} from '@/app/(nosidebar)/AuthCard'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { signInHref, withRedirectBack } from '@/lib/utils/signInHref'

import { ConfirmAccountState, confirmAccount } from './actions'

const INITIAL: ConfirmAccountState = { status: 'idle' }

/**
 * The card's body and actions when the link carried no usable code. At page
 * load it is content to read (`live` off); as the answer to a press it speaks.
 */
export const InvalidCode: FC<{ live?: boolean; returnPath?: string }> = ({
  live = false,
  returnPath
}) => (
  <>
    <AuthCardBody>
      <Alert live={live} title="This link doesn't work">
        If you already confirmed your account, sign in. If the link was cut off,
        open the whole link from your email, or send it again.
      </Alert>
    </AuthCardBody>
    <AuthCardActions>
      <BackToSignInButton returnPath={returnPath} />
      <AuthCardFooter>
        <Link
          href={withRedirectBack('/auth/confirmation/new', returnPath)}
          className="text-primary-text hover:underline"
        >
          Send it again
        </Link>
      </AuthCardFooter>
    </AuthCardActions>
  </>
)

// The press's answer replaces the form that held the focused button, so focus
// moves to the answer instead of falling back to the page.
const PressResult: FC<{ children: ReactNode }> = ({ children }) => {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <div ref={ref} tabIndex={-1} className="outline-none">
      {children}
    </div>
  )
}

// One button that confirms the account. The code arrives in the link and goes
// back in the form's POST, so only a person's press uses it up.
export const ConfirmAccountForm: FC<{
  verificationCode: string
  /** The page to open once signed in (see `getReturnPath`). */
  returnPath?: string
}> = ({ verificationCode, returnPath }) => {
  const [state, formAction, isPending] = useActionState(confirmAccount, INITIAL)

  if (state.status === 'invalid') {
    return (
      <PressResult>
        <InvalidCode live returnPath={returnPath} />
      </PressResult>
    )
  }

  if (state.status === 'verified') {
    return (
      <PressResult>
        <AuthCardBody>
          <Alert tone="success" title="Your account is confirmed">
            You can sign in now.
          </Alert>
        </AuthCardBody>
        <AuthCardActions>
          <Button asChild className="w-full">
            <Link href={signInHref(returnPath)}>Continue to sign in</Link>
          </Button>
        </AuthCardActions>
      </PressResult>
    )
  }

  return (
    <form action={formAction}>
      <input type="hidden" name="verificationCode" value={verificationCode} />
      <AuthCardBody>
        <p className="text-sm">
          Confirm that this email address is yours to finish setting up your
          account.
        </p>
        {/* The button posts a Server Action, which needs the page's script;
            without it the proxy refuses a bare page POST. */}
        <noscript>
          <p className="text-muted-foreground mt-2 text-sm">
            Turn on JavaScript in your browser to confirm your account.
          </p>
        </noscript>
      </AuthCardBody>
      <AuthCardActions>
        <Button type="submit" className="w-full" disabled={isPending}>
          {isPending ? 'Confirming…' : 'Confirm account'}
        </Button>
      </AuthCardActions>
    </form>
  )
}
