import { FC } from 'react'

import { Frame } from '@/lib/components/surface/Frame'
import {
  DescriptionSkeleton,
  ScreenSkeleton
} from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

// Routes: the title, description and Create route button, then the list frame
// of rows with an outline tile, name and two muted lines.
const Loading: FC = () => (
  <ScreenSkeleton
    label="Loading routes"
    titleWidth="w-20"
    description={<DescriptionSkeleton lines={[2, 1]} />}
    actions={<SkeletonBar className="h-8 w-32" />}
  >
    <Frame divided className="overflow-hidden">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-3 px-4 py-3">
          <SkeletonBar className="h-[52px] w-[72px] shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <SkeletonBar className="h-4 w-40 max-w-full" />
            <SkeletonBar className="h-4 w-64 max-w-full" />
            <SkeletonBar className="h-3 w-24" />
          </div>
        </div>
      ))}
    </Frame>
  </ScreenSkeleton>
)

export default Loading
