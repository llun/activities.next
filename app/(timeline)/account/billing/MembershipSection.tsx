'use client'

import { CreditCard, ExternalLink } from 'lucide-react'
import { FC, ReactNode } from 'react'

import { createBillingCheckout, createBillingPortal } from '@/lib/client'
import { PlanLapsedAlert } from '@/lib/components/billing/PlanLapsedAlert'
import { useBillingRedirect } from '@/lib/components/billing/useBillingRedirect'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import type { AccountPlan } from '@/lib/services/billing/accountPlan'
import {
  describePlanPrice,
  formatPlanPrice
} from '@/lib/services/billing/planPrice'
import type { PlanPrice } from '@/lib/services/billing/plans'

interface Props {
  /** What the member joined, such as "x.social". */
  serverName: string
  plan: Pick<
    AccountPlan,
    | 'access'
    | 'status'
    | 'provider'
    | 'billingInterval'
    | 'currentPeriodEnd'
    | 'cancelAtPeriodEnd'
    | 'lapsedAt'
  >
  /** What they pay; null when Stripe does not say. */
  price: PlanPrice | null
  /** What the next payment is, with extra storage; null when not known. */
  nextPayment: PlanPrice | null
  /** Whether Stripe has a page of this member's payments. */
  hasPaymentPage: boolean
}

const Row: FC<{ label: string; children: ReactNode; end?: ReactNode }> = ({
  label,
  children,
  end
}) => (
  <FramedListItem className="flex flex-wrap items-center gap-3 text-sm">
    <span className="min-w-0 flex-1">
      <span className="text-muted-foreground block text-xs">{label}</span>
      <span className="font-medium">{children}</span>
    </span>
    {end}
  </FramedListItem>
)

/** The plan, its next payment and the way to Stripe's page. */
export const MembershipSection: FC<Props> = ({
  serverName,
  plan,
  price,
  nextPayment,
  hasPaymentPage
}) => {
  const checkout = useBillingRedirect(() =>
    createBillingCheckout(plan.billingInterval ?? 'year')
  )
  const portal = useBillingRedirect(createBillingPortal)
  const error = checkout.error || portal.error

  const isGranted = plan.provider === 'manual'
  const hasEnded = plan.lapsedAt !== null
  const isRetrying = plan.status === 'past_due'
  const interval = isGranted ? null : plan.billingInterval
  const terms = !interval
    ? ''
    : price
      ? `, ${describePlanPrice(price, interval)}`
      : `, paid every ${interval}`

  const openPaymentPage = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label="Open Stripe's page"
      onClick={() => void portal.open()}
      disabled={portal.isOpening}
    >
      {portal.isOpening ? 'Opening…' : 'Open'}
      <ExternalLink aria-hidden="true" />
    </Button>
  )

  return (
    <>
      {error ? <Alert title={error} /> : null}
      {plan.lapsedAt !== null ? (
        <PlanLapsedAlert
          access={plan.access}
          lapsedAt={plan.lapsedAt}
          action={
            <Button
              type="button"
              size="sm"
              onClick={() => void checkout.open()}
              disabled={checkout.isOpening}
            >
              <CreditCard aria-hidden="true" />
              {checkout.isOpening ? 'Opening…' : 'Pay now'}
            </Button>
          }
        />
      ) : isRetrying ? (
        <Alert
          tone="warning"
          live={false}
          title="Your last payment did not go through"
        >
          Stripe tries again in the next days. Open Stripe&apos;s page below to
          check your card.
        </Alert>
      ) : null}
      <Section title="Membership">
        <FramedList aria-label="Membership">
          <Row
            label="Plan"
            end={
              isGranted ? (
                <Badge tone="info">Free</Badge>
              ) : hasEnded ? (
                <Badge tone="warning">Ended</Badge>
              ) : isRetrying ? (
                <Badge tone="warning">Not paid</Badge>
              ) : (
                <Badge tone="success">Paid</Badge>
              )
            }
          >
            {serverName}
            {terms}
          </Row>
          {isGranted ? (
            <Row label="Payment">
              Nothing to pay. An admin gave you this plan.
            </Row>
          ) : plan.currentPeriodEnd !== null && !hasEnded && !isRetrying ? (
            <Row label={plan.cancelAtPeriodEnd ? 'Ends on' : 'Next payment'}>
              <FormattedTime value={plan.currentPeriodEnd} />
              {nextPayment && !plan.cancelAtPeriodEnd
                ? `, ${formatPlanPrice(nextPayment)}`
                : null}
            </Row>
          ) : null}
          {hasPaymentPage && !isGranted ? (
            <Row
              label={
                hasEnded ? 'Card and invoices' : 'Card, invoices and cancelling'
              }
              end={openPaymentPage}
            >
              On Stripe&apos;s page
            </Row>
          ) : null}
        </FramedList>
      </Section>
    </>
  )
}
