import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { Frame } from '@/lib/components/surface/Frame'
import { ScreenSkeleton } from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'

// A route's page while it loads: Back, the title and actions, then the one
// frame of map, totals band and elevation chart.
const Loading: FC = () => (
  <div className="space-y-6">
    <BackLink href="/fitness/routes" accessibleName="Back to routes" />
    <ScreenSkeleton
      label="Loading route"
      titleWidth="w-48"
      actions={<SkeletonBar className="h-8 w-72 max-w-full" />}
    >
      <Frame className="overflow-hidden">
        <SkeletonBar className="h-[420px] rounded-none" />
        <StatStrip variant="band" columns={4} className="border-y">
          {[
            { label: 'Distance', icon: MapPin },
            { label: 'Elev gain', icon: TrendingUp },
            { label: 'Elev loss', icon: TrendingDown },
            { label: 'Est. moving time', icon: Clock }
          ].map(({ label, icon }) => (
            <StatCell
              key={label}
              label={label}
              icon={icon}
              value={null}
              loading
            />
          ))}
        </StatStrip>
        <div className="p-4">
          <SkeletonBar className="h-[136px]" />
        </div>
      </Frame>
    </ScreenSkeleton>
  </div>
)

export default Loading
