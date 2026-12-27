'use client'

import { FC, useId } from 'react'

import { RadioCard } from '@/lib/components/surface/RadioCard'
import { RadioGroup } from '@/lib/components/ui/radio-group'
import {
  describePlanPrice,
  describeYearlySaving
} from '@/lib/services/billing/planPrice'
import type { BillingInterval } from '@/lib/services/billing/plans'

import type { PriceTermsView } from './usePriceTerms'

interface Props {
  value: BillingInterval
  onChange: (interval: BillingInterval) => void
  /** Without prices while Stripe does not say; its page names the amount. */
  terms: PriceTermsView
  /** Posts the choice with the form around it. */
  name?: string
}

/** Paying monthly or yearly, in the sign-up form and on the pay page. */
export const PlanIntervalField: FC<Props> = ({
  value,
  onChange,
  terms: { prices, hints, field },
  name
}) => {
  const labelId = useId()
  return (
    <>
      {field}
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
            hint={hints.month ?? 'Charged every month.'}
          />
          <RadioCard
            value="year"
            title={describePlanPrice(prices?.year, 'year')}
            hint={hints.year ?? describeYearlySaving(prices)}
          />
        </RadioGroup>
      </div>
    </>
  )
}
