'use client'

import { CreditCard } from 'lucide-react'
import { FC, useState } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody
} from '@/app/(nosidebar)/AuthCard'
import { createBillingCheckout } from '@/lib/client'
import { PlanIntervalField } from '@/lib/components/billing/PlanIntervalField'
import { useBillingRedirect } from '@/lib/components/billing/useBillingRedirect'
import { usePriceTerms } from '@/lib/components/billing/usePriceTerms'
import { FormattedTime } from '@/lib/components/formatted-time'
import { SignOutDialog } from '@/lib/components/sign-out/SignOutDialog'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { describePlanPrice } from '@/lib/services/billing/planPrice'
import type { BillingInterval, PlanPrices } from '@/lib/services/billing/plans'

import { CheckoutReturn } from './CheckoutReturn'

interface Props {
  logoSrc: string
  /** "@mira@x.social" */
  handle: string
  /** What was chosen at sign-up; null when the sign-up did not ask. */
  interval: BillingInterval | null
  prices: PlanPrices | null
  /** What the plan gives, one line each. */
  included: string[]
  /** Until when the username is kept for them. */
  keptUntil: number
  /** What the bank statement says when it is not the server's own name. */
  statementName: string | null
  /** From the address Stripe sent them back to. */
  checkoutId: string | null
}

/** Where somebody who signed up on a domain that sells a plan pays for it. */
export const PayCard: FC<Props> = ({
  logoSrc,
  handle,
  interval: chosen,
  prices,
  included,
  keptUntil,
  statementName,
  checkoutId
}) => {
  const terms = usePriceTerms(prices)
  const [interval, setBillingInterval] = useState(chosen ?? 'year')
  const [isSigningOut, setIsSigningOut] = useState(false)
  const { open, isOpening, error } = useBillingRedirect(() =>
    createBillingCheckout(interval)
  )

  return (
    <AuthCard
      logoSrc={logoSrc}
      title="Pay to open your profile"
      description={
        <>
          Your email is confirmed.{' '}
          <span className="[overflow-wrap:anywhere]">{handle}</span> is yours
          once you have paid.
        </>
      }
    >
      <AuthCardBody>
        {checkoutId ? <CheckoutReturn checkoutId={checkoutId} isNew /> : null}
        {error ? <Alert title={error} /> : null}
        {chosen ? (
          <>
            {terms.field}
            <div className="space-y-1 text-center">
              <p className="text-2xl font-semibold tracking-tight">
                {describePlanPrice(terms.prices?.[chosen], chosen)}
              </p>
              {terms.hints[chosen] ? (
                <p className="text-muted-foreground text-xs">
                  {terms.hints[chosen]}
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <PlanIntervalField
            value={interval}
            onChange={setBillingInterval}
            terms={terms}
          />
        )}
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
          {included.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </AuthCardBody>
      <AuthCardActions>
        <Button
          type="button"
          className="w-full"
          onClick={() => void open()}
          disabled={isOpening}
        >
          <CreditCard aria-hidden="true" />
          {isOpening ? 'Opening…' : 'Continue to payment'}
        </Button>
        <p className="text-muted-foreground text-center text-xs">
          You pay on Stripe&apos;s page.{' '}
          {statementName ? `Your statement will say ${statementName}. ` : null}
          We keep your username until{' '}
          <FormattedTime value={keptUntil} format="dateTime" />.
        </p>
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={() => setIsSigningOut(true)}
        >
          Sign out
        </Button>
        <SignOutDialog open={isSigningOut} onOpenChange={setIsSigningOut} />
      </AuthCardActions>
    </AuthCard>
  )
}
