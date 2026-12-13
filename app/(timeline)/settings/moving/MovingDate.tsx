'use client'

import { FC } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'

/**
 * A cooldown or migration date as "23 Nov 2026". The server cannot know the
 * viewer's zone: UTC until hydration, then local (the PolicyDate pattern).
 */
export const MovingDate: FC<{ at: string | number }> = ({ at }) => (
  <FormattedTime value={at} />
)
