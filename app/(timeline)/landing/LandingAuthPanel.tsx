import { Fingerprint, Lock } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { AgreementLinks } from '@/app/(nosidebar)/auth/signup/AgreementLabel'
import { PlanIncludedList } from '@/lib/components/billing/PlanIncludedList'
import { PlanPriceLine } from '@/lib/components/billing/PlanPriceLine'
import { Button } from '@/lib/components/ui/button'
import type { PlanPrices } from '@/lib/services/billing/plans'

interface LandingAuthPanelProps {
  serviceName: string
  /**
   * Whether the server accepts new account sign-ups. When `false`, the panel
   * drops the "Create account" path for a sign-in-only "registration closed"
   * notice. Defaults to open.
   */
  signupOpen?: boolean
  /** Closed only until tomorrow: the domain took all it may today. */
  signupFull?: boolean
  /** What an account costs; null where sign-up is free. */
  prices?: PlanPrices | null
  /** What it gives, one line each (`getPlanIncluded`). */
  included?: string[]
  /** Which of these the domain has; neither drops the agreement line. */
  agreement?: { terms: boolean; privacy: boolean }
  /** The visited domain, for the closed notice ("birds.example isn't …"). */
  domain?: string
}

/**
 * Right column of the logged-out landing: the minimal create/sign-in entry. The
 * CTAs link to the real auth routes (`/auth/signup`, `/auth/signin`) rather than
 * re-implementing the credential/passkey flows; the passkey CTA points at the
 * sign-in page where the WebAuthn button lives.
 *
 * When `signupOpen` is `false` (the design's `*-registration-closed.html`
 * variant) the "Create account" path is replaced by a "registration closed"
 * notice and sign-in becomes the primary action.
 */
export const LandingAuthPanel: FC<LandingAuthPanelProps> = ({
  serviceName,
  signupOpen = true,
  signupFull = false,
  prices = null,
  included = [],
  agreement,
  domain
}) => {
  if (!signupOpen) {
    return (
      <div className="flex h-full flex-col justify-center px-7 py-9 sm:px-14 sm:py-14">
        <div className="mx-auto w-full max-w-[360px]">
          <h2 className="text-2xl font-semibold tracking-tight">
            Welcome back
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Sign in to your account to continue.
          </p>

          <div className="mt-6 flex items-start gap-3 rounded-lg border bg-muted/40 p-3.5">
            <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Lock className="size-[15px]" />
            </span>
            <div>
              <p className="text-sm font-medium">
                {signupFull
                  ? 'Sign-ups are full for today'
                  : `Sign-ups on ${serviceName} are closed`}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {signupFull
                  ? 'Come back tomorrow.'
                  : `${domain ?? 'This server'} isn't accepting new members right now.`}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-2.5">
            <Button asChild className="h-11 w-full">
              <Link href="/auth/signin">Sign in</Link>
            </Button>
            <Button asChild variant="outline" className="h-11 w-full">
              <Link href="/auth/signin">
                <Fingerprint className="size-4" /> Sign in with a passkey
              </Link>
            </Button>
          </div>

          {signupFull ? null : (
            <p className="mt-7 text-xs leading-relaxed text-muted-foreground">
              Want to join {serviceName}? Ask the people who run it for an
              invite.
            </p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col justify-center px-7 py-9 sm:px-14 sm:py-14">
      <div className="mx-auto w-full max-w-[360px]">
        <h2 className="text-2xl font-semibold tracking-tight">
          Join {serviceName}
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {prices ? (
            <>
              <PlanPriceLine prices={prices} /> No ads.
            </>
          ) : (
            'Create an account or sign in to continue.'
          )}
        </p>
        {prices ? <PlanIncludedList lines={included} className="mt-4" /> : null}

        <div className="mt-7 flex flex-col gap-2.5">
          <Button asChild className="h-11 w-full">
            <Link href="/auth/signup">Create account</Link>
          </Button>
          <Button asChild variant="outline" className="h-11 w-full">
            <Link href="/auth/signin">Sign in</Link>
          </Button>
        </div>

        <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          or
          <span className="h-px flex-1 bg-border" />
        </div>

        <Button asChild variant="outline" className="h-11 w-full">
          <Link href="/auth/signin">
            <Fingerprint className="size-4" /> Sign in with a passkey
          </Link>
        </Button>

        {agreement?.terms || agreement?.privacy ? (
          <p className="mt-7 text-xs leading-relaxed text-muted-foreground">
            By continuing you agree to the{' '}
            <AgreementLinks
              terms={agreement.terms}
              privacy={agreement.privacy}
              termsLabel="Terms"
              privacyLabel="Privacy Policy"
            />
            .
          </p>
        ) : null}
      </div>
    </div>
  )
}
