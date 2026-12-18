import { FC } from 'react'

import {
  DescriptionSkeleton,
  ScreenSkeleton
} from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

import { TrainingSkeleton } from './TrainingView'

// Training while it loads: the title and description, the range control, then
// the view's own skeleton (the stat strip and both charts) with its one status.
const Loading: FC = () => (
  <ScreenSkeleton titleWidth="w-24" description={<DescriptionSkeleton />}>
    <div className="space-y-6">
      <SkeletonBar className="h-11 w-72 max-w-full rounded-lg" />
      <TrainingSkeleton />
    </div>
  </ScreenSkeleton>
)

export default Loading
