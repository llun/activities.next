'use client'

import {
  ArrowRightLeft,
  CreditCard,
  Download,
  LogOut,
  type LucideIcon
} from 'lucide-react'
import { usePathname } from 'next/navigation'
import { FC, ReactNode, useState } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody
} from '@/app/(nosidebar)/AuthCard'
import { createBillingCheckout } from '@/lib/client'
import { BackLink } from '@/lib/components/back-link'
import { useBillingRedirect } from '@/lib/components/billing/useBillingRedirect'
import { FormattedTime } from '@/lib/components/formatted-time'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { SignOutDialog } from '@/lib/components/sign-out/SignOutDialog'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Button } from '@/lib/components/ui/button'
import {
  type BillingAccess,
  getLapseDates
} from '@/lib/services/billing/access'
import {
  BILLING_PATH,
  type BillingInterval
} from '@/lib/services/billing/plans'

const EXPORT_PATH = '/account/import-export'
const MOVING_PATH = '/settings/moving'
// The pages that keep working, and the papers the member agreed to.
const OPEN_PATHS = [
  BILLING_PATH,
  EXPORT_PATH,
  MOVING_PATH,
  '/terms-of-service',
  '/privacy-policy'
]

interface Props {
  logoSrc?: string
  access: BillingAccess
  lapsedAt: number
  /** How the member paid before, and pays again. */
  interval: BillingInterval
  children: ReactNode
}

const Choice: FC<{ icon: LucideIcon; name: string; hint: string }> = ({
  icon: Icon,
  name,
  hint
}) => (
  <span className="flex items-center gap-3">
    <Icon aria-hidden="true" className="text-muted-foreground size-4" />
    <span className="flex-1 text-sm">
      <span className="block font-medium">{name}</span>
      <span className="text-muted-foreground block text-xs">{hint}</span>
    </span>
  </span>
)

/**
 * The web app of an account whose plan has not been paid for so long that only
 * paying, exporting, moving away and signing out are left. Chosen here by the
 * address, because a layout stays as it is while its reader moves between
 * pages. It hides pages and guards nothing: what such an account may do is
 * decided where it is done (`lib/services/billing/access.ts`).
 */
export const PausedAccount: FC<Props> = ({
  logoSrc,
  access,
  lapsedAt,
  interval,
  children
}) => {
  const pathname = usePathname()
  const [isSigningOut, setIsSigningOut] = useState(false)
  const { open, isOpening, error } = useBillingRedirect(() =>
    createBillingCheckout(interval)
  )

  if (OPEN_PATHS.includes(pathname)) {
    return (
      <main
        id={MAIN_CONTENT_ID}
        className="mx-auto min-h-dvh w-full max-w-content px-4 pb-6 outline-none"
      >
        <BackLink href="/" className="py-3" accessibleName="Back to start" />
        {children}
      </main>
    )
  }

  return (
    <main
      id={MAIN_CONTENT_ID}
      className="flex min-h-dvh items-center justify-center px-4 py-12 outline-none"
    >
      <div className="w-full max-w-md">
        <AuthCard
          logoSrc={logoSrc}
          title="Your account is paused"
          description={
            <>
              Your plan ended on <FormattedTime value={lapsedAt} />.
            </>
          }
        >
          <AuthCardBody>
            {error ? <Alert title={error} /> : null}
            <Alert
              tone="warning"
              live={false}
              title={
                access === 'frozen' ? (
                  <>
                    Deleted on{' '}
                    <FormattedTime value={getLapseDates(lapsedAt).deleteAt} />
                  </>
                ) : (
                  'About to be deleted'
                )
              }
            >
              Pay to use your profile, posts and followers again at once.
            </Alert>
            <FramedList aria-label="Other choices">
              <FramedListItem href={EXPORT_PATH} chevron>
                <Choice
                  icon={Download}
                  name="Download your archive"
                  hint="Posts, photos and lists."
                />
              </FramedListItem>
              <FramedListItem href={MOVING_PATH} chevron>
                <Choice
                  icon={ArrowRightLeft}
                  name="Move to another account"
                  hint="Take your followers with you."
                />
              </FramedListItem>
            </FramedList>
          </AuthCardBody>
          <AuthCardActions>
            <Button
              type="button"
              className="w-full"
              onClick={() => void open()}
              disabled={isOpening}
            >
              <CreditCard aria-hidden="true" />
              {isOpening ? 'Opening…' : 'Pay and continue'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => setIsSigningOut(true)}
            >
              <LogOut aria-hidden="true" />
              Sign out
            </Button>
            <SignOutDialog open={isSigningOut} onOpenChange={setIsSigningOut} />
          </AuthCardActions>
        </AuthCard>
      </div>
    </main>
  )
}
