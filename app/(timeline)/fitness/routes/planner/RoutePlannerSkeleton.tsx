import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import {
  ScreenSkeleton,
  StatStripSkeleton
} from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

const TOTALS = [
  { label: 'Distance', icon: MapPin },
  { label: 'Elev gain', icon: TrendingUp },
  { label: 'Elev loss', icon: TrendingDown },
  { label: 'Est. moving time', icon: Clock }
]

/**
 * The planner while its page loads: Back, the title with Cancel and Save, then
 * the frame's toolbar, map and totals.
 */
export const RoutePlannerSkeleton: FC<{ label: string }> = ({ label }) => (
  <div className="space-y-6">
    <BackLink href="/fitness/routes" accessibleName="Back to routes" />
    <ScreenSkeleton
      label={label}
      titleWidth="w-28"
      description={false}
      actions={
        <>
          <SkeletonBar className="h-(--control-h) w-20" />
          <SkeletonBar className="h-(--control-h) w-28" />
        </>
      }
    >
      <div aria-hidden className="overflow-hidden rounded-lg border">
        <div className="border-b px-3 py-2">
          <SkeletonBar className="h-8 w-full" />
        </div>
        <SkeletonBar className="h-[500px] w-full rounded-none" />
      </div>
      <StatStripSkeleton cells={TOTALS} />
    </ScreenSkeleton>
  </div>
)
