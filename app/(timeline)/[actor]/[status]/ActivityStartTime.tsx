import { FC } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'

interface Props {
  timestamp: number
}

/**
 * When the activity started ("4 Oct 2026, 09:22"), in the viewer's own time
 * zone. The server does not know that zone and renders UTC; hydration repeats
 * that text and the local one replaces it straight after, so there is no
 * hydration mismatch.
 */
export const ActivityStartTime: FC<Props> = ({ timestamp }) => (
  <FormattedTime value={timestamp} format="dateTime" />
)
