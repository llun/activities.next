import { FC } from 'react'

import {
  GALLERY_GRID_CLASSES,
  GALLERY_GRID_CONTAINER
} from '@/lib/components/gallery/galleryGridClasses'
import { cn } from '@/lib/utils'

interface Props {
  /** How many placeholder tiles (default 12). */
  tiles?: number
  /**
   * What a screen reader hears, as one polite `role="status"`. Leave it out
   * when the screen it sits in already announces itself.
   */
  label?: string
  /** Leave room under each tile for the caption the loaded grid prints. */
  captions?: boolean
  className?: string
}

/**
 * The gallery's photo grid while it loads: square shimmer tiles on the same
 * container-query grid `GalleryGrid` uses (`GALLERY_GRID_CLASSES`), so the
 * page does not move when the photos arrive. Used by the paged grid and by the
 * gallery `loading.tsx`s.
 */
export const GalleryGridSkeleton: FC<Props> = ({
  tiles = 12,
  label,
  captions = false,
  className
}) => (
  <div
    data-slot="gallery-grid-skeleton"
    role={label ? 'status' : undefined}
    aria-busy="true"
    className={GALLERY_GRID_CONTAINER}
  >
    {label ? <span className="sr-only">{label}</span> : null}
    <div data-grid-skeleton="" className={cn(GALLERY_GRID_CLASSES, className)}>
      {Array.from({ length: tiles }, (_, index) =>
        captions ? (
          <div key={index} aria-hidden="true" className="space-y-1.5">
            <div className="skeleton aspect-square rounded-none" />
            <div className="skeleton h-3.5 w-2/3 rounded-sm" />
          </div>
        ) : (
          <div
            key={index}
            aria-hidden="true"
            className="skeleton aspect-square rounded-none"
          />
        )
      )}
    </div>
  </div>
)
