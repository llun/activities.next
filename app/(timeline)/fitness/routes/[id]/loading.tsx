import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import { FC } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { PageHeader } from '@/lib/components/page-header'
import { Frame } from '@/lib/components/surface/Frame'
import { DescriptionSkeleton } from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'

// A route's page while it loads: Back, the title and actions, then the one
// frame of map, totals band and elevation chart. `ScreenSkeleton`'s header,
// but with the actions on their own row below `sm`, as `RouteDetailView`'s.
const Loading: FC = () => (
  <div className="space-y-6">
    <BackLink href="/fitness/routes" accessibleName="Back to routes" />
    <div aria-busy="true" className="space-y-6">
      <span role="status" className="sr-only">
        Loading route
      </span>
      <PageHeader
        title={<SkeletonBar className="h-7 w-48" />}
        description={<DescriptionSkeleton />}
        stackActionsOnMobile
        actions={<SkeletonBar className="h-8 w-72 max-w-full" />}
      />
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
    </div>
  </div>
)

export default Loading
