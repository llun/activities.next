import { CreditCard } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { PlanLapsedAlert } from '@/lib/components/billing/PlanLapsedAlert'
import { Button } from '@/lib/components/ui/button'
import type { BillingAccess } from '@/lib/services/billing/access'
import { BILLING_PATH } from '@/lib/services/billing/plans'

interface Props {
  access: BillingAccess
  lapsedAt: number
}

/** The lapse notice above the Timeline's composer, leading to the way to pay. */
export const PlanLapsedNotice: FC<Props> = ({ access, lapsedAt }) => (
  // The page header is flush below `md` (as in ShareTargetIntake).
  <div className="max-md:mt-4">
    <PlanLapsedAlert
      access={access}
      lapsedAt={lapsedAt}
      action={
        <Button asChild size="sm">
          <Link href={BILLING_PATH}>
            <CreditCard aria-hidden="true" />
            Pay now
          </Link>
        </Button>
      }
    />
  </div>
)
