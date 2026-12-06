import { FC } from 'react'

import {
  DescriptionSkeleton,
  ScreenSkeleton
} from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

// Compare while it loads: the title and description, the file chips, the
// axis controls and the chart's rows.
const Loading: FC = () => (
  <ScreenSkeleton
    titleWidth="w-24"
    description={<DescriptionSkeleton />}
    label="Loading comparison"
  >
    <div className="space-y-6">
      <SkeletonBar className="h-24 w-full rounded-lg" />
      <SkeletonBar className="h-20 w-full rounded-lg" />
      <SkeletonBar className="h-96 w-full rounded-lg" />
    </div>
  </ScreenSkeleton>
)

export default Loading
