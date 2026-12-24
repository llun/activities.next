import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { Frame } from '@/lib/components/surface/Frame'
import { ScreenSkeleton } from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'

const TOTALS = [
  { label: 'Distance', icon: MapPin },
  { label: 'Elev gain', icon: TrendingUp },
  { label: 'Elev loss', icon: TrendingDown },
  { label: 'Est. moving time', icon: Clock }
]

/**
 * The planner while its page loads, in `RoutePlanner`'s shape: Back, the title
 * with Cancel and Save, one frame of toolbar, map, hint line, totals and (for
 * a saved route) the elevation chart, then the Waypoints section: the saved
 * route's rows, or the one line a new route starts with.
 */
export const RoutePlannerSkeleton: FC<{ label: string; saved?: boolean }> = ({
  label,
  saved = false
}) => (
  <div aria-busy="true" className="space-y-6">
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
      <Frame className="overflow-hidden">
        {/* `PlannerToolbar`'s parts, wrapping as it does on a phone: sport
            and Manual mode, Upload, then the icon buttons. */}
        <div className="border-b px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <SkeletonBar className="h-(--control-h) w-24" />
            <div className="flex items-center gap-2 px-1">
              <SkeletonBar className="h-[1.15rem] w-8" />
              <SkeletonBar className="h-4 w-20" />
            </div>
            <SkeletonBar className="h-8 w-44" />
            <div className="ml-auto flex items-center gap-1">
              {Array.from({ length: 5 }, (_, index) => (
                <SkeletonBar key={index} className="size-8" />
              ))}
            </div>
          </div>
        </div>
        <SkeletonBar className="h-[500px] rounded-none" />
        {/* The map's resize handle. */}
        <div className="h-4 border-t bg-muted/40" />
        <div className="border-t px-4 py-2">
          <div className="flex h-4 items-center">
            <SkeletonBar className="h-3 w-3/4" />
          </div>
        </div>
        <StatStrip
          variant="summary"
          columns={4}
          className="rounded-none border-0 border-t"
        >
          {TOTALS.map(({ label, icon }) => (
            <StatCell
              key={label}
              label={label}
              icon={icon}
              value={null}
              loading
            />
          ))}
        </StatStrip>
        {saved ? (
          <div className="border-t px-4 py-3">
            <SkeletonBar className="h-[120px]" />
          </div>
        ) : null}
      </Frame>
      {/* `Section`'s heading row, then its content. */}
      <div aria-hidden className="space-y-3">
        <div className="flex h-6 items-center">
          <SkeletonBar className="h-5 w-28" />
        </div>
        {saved ? (
          <Frame divided>
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <SkeletonBar className="h-5 w-24" />
                  <SkeletonBar className="h-4 w-40" />
                </div>
                <SkeletonBar className="size-8 shrink-0" />
              </div>
            ))}
          </Frame>
        ) : (
          <div className="flex h-5 items-center">
            <SkeletonBar className="h-4 w-80 max-w-full" />
          </div>
        )}
      </div>
    </ScreenSkeleton>
  </div>
)
