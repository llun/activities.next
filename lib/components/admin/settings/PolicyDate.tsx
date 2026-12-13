import { FC } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'

/**
 * A terms or privacy "last updated" date, as "12 Oct 2026". The server cannot
 * know the viewer's zone: UTC until hydration, then local.
 */
export const PolicyDate: FC<{ at: number }> = ({ at }) => (
  <FormattedTime value={at} />
)
