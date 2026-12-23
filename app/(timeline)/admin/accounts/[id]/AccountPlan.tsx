import { ExternalLink } from 'lucide-react'
import { FC, ReactNode } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'
import type { AccountPlan as Plan } from '@/lib/services/billing/accountPlan'
import type { BillingPlan } from '@/lib/services/billing/plans'

interface Props {
  plan: Pick<
    Plan,
    | 'plan'
    | 'status'
    | 'provider'
    | 'currentPeriodEnd'
    | 'cancelAtPeriodEnd'
    | 'lapsedAt'
    | 'providerSubscriptionId'
  >
}

const PLAN_NAMES: Record<BillingPlan, string> = {
  shared: 'Shared domain',
  domain: 'Own domain'
}

const describeStanding = ({
  status,
  provider,
  currentPeriodEnd,
  cancelAtPeriodEnd,
  lapsedAt
}: Props['plan']): ReactNode => {
  if (lapsedAt !== null) {
    return (
      <>
        ended on <FormattedTime value={lapsedAt} />
      </>
    )
  }
  if (provider === 'manual') return 'given by an admin'
  if (status === 'pending') return 'waiting for the first payment'
  if (status === 'past_due') return 'the last payment failed'
  if (currentPeriodEnd === null) return 'paid'
  return (
    <>
      {cancelAtPeriodEnd ? 'ends on' : 'paid until'}{' '}
      <FormattedTime value={currentPeriodEnd} />
    </>
  )
}

/** What an account pays for and how that stands, for a moderator. */
export const AccountPlan: FC<Props> = ({ plan }) => (
  <span className="flex flex-wrap items-center gap-x-2">
    <span>
      {PLAN_NAMES[plan.plan]}, {describeStanding(plan)}
    </span>
    {plan.providerSubscriptionId ? (
      <a
        href={`https://dashboard.stripe.com/subscriptions/${encodeURIComponent(plan.providerSubscriptionId)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary-text inline-flex items-center gap-1 underline"
      >
        Open in Stripe
        <ExternalLink aria-hidden="true" className="size-3.5" />
      </a>
    ) : null}
  </span>
)
