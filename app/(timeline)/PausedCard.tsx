'use client'

import {
  ArrowRightLeft,
  CreditCard,
  Download,
  LogOut,
  type LucideIcon
} from 'lucide-react'
import { FC, useState } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody
} from '@/app/(nosidebar)/AuthCard'
import { createBillingCheckout } from '@/lib/client'
import { useBillingRedirect } from '@/lib/components/billing/useBillingRedirect'
import { FormattedTime } from '@/lib/components/formatted-time'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { SignOutDialog } from '@/lib/components/sign-out/SignOutDialog'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Button } from '@/lib/components/ui/button'
import { getLapseDates } from '@/lib/services/billing/access'

import {
  EXPORT_PATH,
  MOVING_PATH,
  type PausedCardProps
} from './pausedCardProps'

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

/** What an account that is paused can still do: pay, take its data, leave. */
export const PausedCard: FC<PausedCardProps> = ({
  logoSrc,
  access,
  lapsedAt,
  interval
}) => {
  const [isSigningOut, setIsSigningOut] = useState(false)
  const { open, isOpening, error } = useBillingRedirect(() =>
    createBillingCheckout(interval)
  )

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
