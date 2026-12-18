import { FC } from 'react'

import {
  DescriptionSkeleton,
  ScreenSkeleton
} from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'

const TILES = [
  'Top suggestion right',
  'Right in top 3',
  'Photos checked',
  'No suggestion'
]

// Suggestions: the title, the four tiles (no icons, as loaded) and the two
// tables, each a heading bar over a header band and rows.
const Loading: FC = () => (
  <ScreenSkeleton
    label="Loading suggestions"
    titleWidth="w-28"
    description={<DescriptionSkeleton lines={[2, 1]} />}
  >
    <div aria-hidden="true" className="space-y-6">
      <StatStrip variant="summary" columns={4}>
        {TILES.map((label) => (
          <StatCell key={label} label={label} value={null} loading />
        ))}
      </StatStrip>
      {[4, 3].map((rows, table) => (
        <div key={table} className="space-y-3">
          <SkeletonBar className="h-5 w-28" />
          <div className="rounded-lg border">
            <div className="bg-muted/40 h-10 border-b" />
            {Array.from({ length: rows }, (_, index) => (
              <div
                key={index}
                className="flex items-center gap-6 border-b px-3 py-3 last:border-b-0"
              >
                <SkeletonBar className="h-4 w-1/4 max-w-40" />
                <SkeletonBar className="ml-auto h-4 w-1/3" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  </ScreenSkeleton>
)

export default Loading
