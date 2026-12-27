'use client'

import { FC } from 'react'

import { describePlanPrice } from '@/lib/services/billing/planPrice'
import type { PlanPrices } from '@/lib/services/billing/plans'

import { usePriceTerms } from './usePriceTerms'

/** "$3 a month or $36 a year", for the start page. */
export const PlanPriceLine: FC<{ prices: PlanPrices }> = ({ prices }) => {
  const { prices: shown, note } = usePriceTerms(prices)
  return (
    <>
      {describePlanPrice(shown?.month, 'month')} or{' '}
      {describePlanPrice(shown?.year, 'year')}
      {note}.
    </>
  )
}
