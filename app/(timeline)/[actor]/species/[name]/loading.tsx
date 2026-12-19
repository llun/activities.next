import { Clock, Images, Sparkles } from 'lucide-react'
import { FC } from 'react'

import { GalleryGridSkeleton } from '@/lib/components/gallery/GalleryGridSkeleton'
import { MobileCompactHeader } from '@/lib/components/layout/mobile-compact-header'
import { StatStripSkeleton } from '@/lib/components/surface/ScreenSkeleton'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'

// A species page's skeleton: the Back and Copy link row, the name and
// scientific name, the category and taxon lines, the figures and the first
// photos, in the loaded `PublicSpeciesView`'s own containers. The owner's
// note and the Where cell depend on the data, so they stay out. It stands in for the profile's
// `loading.tsx` above it, whose banner and avatar would flash for a page that
// has neither, and keeps the signed-in mobile bar and desktop top padding the
// loaded page has (the public shell has its own spacing).
const Loading: FC = () => (
  <>
    <MobileCompactHeader
      title={<span className="skeleton block h-5 w-16 rounded-md" />}
      as="p"
    />
    <div
      aria-busy="true"
      className="space-y-6 md:pt-8 group-data-[shell=public]/shell:md:pt-0"
    >
      <div
        aria-hidden="true"
        className="flex items-center justify-between gap-3"
      >
        <div className="skeleton h-6 w-28 rounded-md max-md:min-h-11" />
        <div className="skeleton h-8 w-24 rounded-md pointer-coarse:h-10" />
      </div>
      <div aria-hidden="true" className="space-y-1">
        <SkeletonBar className="h-7 w-48" />
        <SkeletonBar className="h-5 w-36" />
      </div>
      {/* The category and taxon lines, pulled up under the heading as the
          loaded `GallerySubjectFacts` pulls them. */}
      <SkeletonBar className="-mt-4 h-5 w-20" />
      <SkeletonBar className="-mt-4 h-5 w-80 max-w-full" />
      <div aria-hidden="true">
        <StatStripSkeleton
          cells={[
            { label: 'First seen', icon: Sparkles },
            { label: 'Last seen', icon: Clock },
            { label: 'Photos', icon: Images }
          ]}
        />
      </div>
      <GalleryGridSkeleton label="Loading species" />
    </div>
  </>
)

export default Loading
