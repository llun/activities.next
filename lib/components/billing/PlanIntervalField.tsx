'use client'

import { FC, useId } from 'react'

import { RadioCard } from '@/lib/components/surface/RadioCard'
import { RadioGroup } from '@/lib/components/ui/radio-group'
import {
  describePlanPrice,
  describeYearlySaving
} from '@/lib/services/billing/planPrice'
import type { BillingInterval, PlanPrices } from '@/lib/services/billing/plans'

interface Props {
  value: BillingInterval
  onChange: (interval: BillingInterval) => void
  /** Null while Stripe does not say; its page names the amount either way. */
  prices: PlanPrices | null
  /** Posts the choice with the form around it. */
  name?: string
}

/** Paying monthly or yearly, in the sign-up form and on the pay page. */
export const PlanIntervalField: FC<Props> = ({
  value,
  onChange,
  prices,
  name
}) => {
  const labelId = useId()
  return (
    <div className="space-y-2">
      <p id={labelId} className="text-sm font-medium">
        How to pay
      </p>
      <RadioGroup
        aria-labelledby={labelId}
        name={name}
        value={value}
        onValueChange={(interval) => onChange(interval as BillingInterval)}
        className="gap-2"
      >
        <RadioCard
          value="month"
          title={describePlanPrice(prices?.month, 'month')}
          hint="Charged every month."
        />
        <RadioCard
          value="year"
          title={describePlanPrice(prices?.year, 'year')}
          hint={describeYearlySaving(prices)}
        />
      </RadioGroup>
    </div>
  )
}
