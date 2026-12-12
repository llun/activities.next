'use client'

import Link from 'next/link'
import { FC, useActionState } from 'react'

import {
  AuthCardActions,
  AuthCardBody,
  AuthCardFooter,
  BackToSignInButton
} from '@/app/(nosidebar)/AuthCard'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'

import { ConfirmAccountState, confirmAccount } from './actions'

const INITIAL: ConfirmAccountState = { status: 'idle' }

/** The card's body and actions when the link carried no usable code. */
export const InvalidCode: FC = () => (
  <>
    <AuthCardBody>
      <Alert live={false} title="This link doesn't work">
        It may be incomplete, or already used. Open the whole link from your
        email, or ask for a new one.
      </Alert>
    </AuthCardBody>
    <AuthCardActions>
      <BackToSignInButton />
      <AuthCardFooter>
        <Link
          href="/auth/confirmation/new"
          className="text-primary-text hover:underline"
        >
          Send a new link
        </Link>
      </AuthCardFooter>
    </AuthCardActions>
  </>
)

// One button that confirms the account. The code arrives in the link and goes
// back in the form's POST, so only a person's press uses it up.
export const ConfirmAccountForm: FC<{ verificationCode: string }> = ({
  verificationCode
}) => {
  const [state, formAction, isPending] = useActionState(confirmAccount, INITIAL)

  if (state.status === 'invalid') return <InvalidCode />

  if (state.status === 'verified') {
    return (
      <>
        <AuthCardBody>
          <Alert tone="success" title="Your account is confirmed">
            You can sign in now.
          </Alert>
        </AuthCardBody>
        <AuthCardActions>
          <Button asChild className="w-full">
            <Link href="/auth/signin">Continue to sign in</Link>
          </Button>
        </AuthCardActions>
      </>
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
