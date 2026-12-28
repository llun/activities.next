import Image from 'next/image'
import Link from 'next/link'
import { FC, ReactNode } from 'react'

import { Frame } from '@/lib/components/surface/Frame'
import { Button } from '@/lib/components/ui/button'
import { cn } from '@/lib/utils'
import { signInHref } from '@/lib/utils/signInHref'

interface Props {
  /** The page's one h1: sentence case, saying what this screen is for. */
  title: ReactNode
  /** Muted line under the title. */
  description?: ReactNode
  /**
   * The brand mark above the title. Absolute URL on the configured host (see
   * `getAuthLogoSrc`), so it resolves against the canonical origin.
   */
  logoSrc?: string
  /** A mark drawn in place of the logo (the Bluesky sign-in app tile). */
  mark?: ReactNode
  /**
   * For a page with no form (only `auth/error` today): the "other" link, in an
   * `AuthCardActions` band under the content. A form page puts its own
   * `AuthCardActions` inside its `<form>` instead, so the submit button stays
   * in the form.
   */
  footer?: ReactNode
  children?: ReactNode
}

/**
 * The card every standalone auth page sits in, and the box of its form: the
 * kit's `Frame` look (flat `rounded-lg border bg-background`, no shadow), with
 * the logo, a `text-xl` sentence-case h1 and a muted description centred in the
 * header, then the page's `AuthCardBody` (fields, labels above controls, no
 * inner `Frame`) and `AuthCardActions` (the one rule, then the submit button
 * and links). The `(nosidebar)` layout supplies the centring and the 28rem cap.
 * Failures go in an `Alert`.
 */
export const AuthCard: FC<Props> = ({
  title,
  description,
  logoSrc,
  mark,
  footer,
  children
}) => (
  <Frame>
    <div
      className={cn(
        'space-y-2 p-6 text-center',
        // Body or actions follow with their own top padding; a header-only
        // card (an empty state) keeps its bottom padding.
        (children || footer) && 'pb-0'
      )}
    >
      {mark ? (
        <div className="mb-3 flex justify-center">{mark}</div>
      ) : logoSrc ? (
        <Image
          src={logoSrc}
          alt=""
          aria-hidden="true"
          width={48}
          height={48}
          className="mx-auto mb-3 h-12 w-12 object-contain"
        />
      ) : null}
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {description ? (
        <p className="text-sm text-muted-foreground">{description}</p>
      ) : null}
    </div>
    {children}
    {footer ? (
      // With no body the band would butt against the header's description.
      <AuthCardActions afterHeader={!children}>{footer}</AuthCardActions>
    ) : null}
  </Frame>
)

/** The column of fields (or other content) under an auth card's header. */
export const AuthCardBody: FC<{ children: ReactNode }> = ({ children }) => (
  <div data-slot="auth-card-body" className="space-y-4 px-6 pt-6 pb-6">
    {children}
  </div>
)

/**
 * The action band at the bottom of an auth card, set off by the card's one top
 * border: the full-width submit button, any secondary action (the passkey
 * button) and the "Don't have an account? Create account" style line (an
 * `AuthCardFooter`). The band keeps the normal text colour and alignment so an
 * `Alert` in it reads like everywhere else; only `AuthCardFooter` is centred and
 * muted. It hides itself while it has no content (the passkey button renders
 * nothing until support is detected). `afterHeader` is for a band that
 * follows the header directly, with no body in between; while empty it shrinks
 * to a 24px spacer instead of hiding, so the header keeps its bottom spacing.
 */
export const AuthCardActions: FC<{
  children: ReactNode
  afterHeader?: boolean
}> = ({ children, afterHeader = false }) => (
  <div
    data-slot="auth-card-actions"
    className={cn(
      'grid gap-3 border-t px-6 py-5',
      // An empty band hides itself; one right under the header keeps a 24px
      // spacer instead, so the header's bottom spacing does not collapse.
      afterHeader
        ? 'mt-6 empty:mt-0 empty:h-6 empty:border-0 empty:p-0'
        : 'empty:hidden'
    )}
  >
    {children}
  </div>
)

/** The centred, muted line of links in an auth card's action band. */
export const AuthCardFooter: FC<{ children: ReactNode }> = ({ children }) => (
  <p className="text-center text-sm text-muted-foreground">{children}</p>
)

/**
 * The one way back to the sign-in page from an auth card: a full-width outline
 * button in the card's action band, the same on every page that offers it.
 * `returnPath` (already read through `getReturnPath`) is kept for afterwards.
 */
export const BackToSignInButton: FC<{ returnPath?: string }> = ({
  returnPath
}) => (
  <Button asChild variant="outline" className="w-full">
    <Link href={signInHref(returnPath)}>Back to sign in</Link>
  </Button>
)
