import type { ComponentProps } from 'react'

import type { GalleryEditDetailsDialog as Dialog } from '@/lib/components/gallery/GalleryEditDetailsDialog'
import { createPreloadable } from '@/lib/components/lazy/createPreloadable'

// Rendered only while the owner is editing a photo, so its code (and the media
// details dialog behind it) stays out of every timeline page's initial bundle.
// Drawn through `useLoadOnPress`, so nothing stands in for it.
export const galleryEditDetailsDialog = createPreloadable<
  ComponentProps<typeof Dialog>
>(
  () =>
    import('@/lib/components/gallery/GalleryEditDetailsDialog').then(
      (module) => module.GalleryEditDetailsDialog
    ),
  () => null
)
