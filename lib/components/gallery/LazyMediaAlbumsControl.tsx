'use client'

import { ComponentProps, FC, useEffect, useState } from 'react'

import type { MediaAlbumsControl } from '@/lib/components/gallery/MediaAlbumsControl'
import { MediaAlbumsPillSkeleton } from '@/lib/components/gallery/MediaAlbumsPillSkeleton'
import { createPreloadable } from '@/lib/components/lazy/createPreloadable'

type Props = ComponentProps<typeof MediaAlbumsControl>

// No `next/dynamic` here: a failed one stays failed, and takes the page down.
const {
  Component: LoadedControl,
  preload,
  isPreloaded
} = createPreloadable<Props>(
  () =>
    import('@/lib/components/gallery/MediaAlbumsControl').then(
      (module) => module.MediaAlbumsControl
    ),
  () => null
)

/**
 * The viewer's albums button, whose code (the menu, the New album dialog and
 * the album picker) loads only for the owner. Where it cannot load, offline for
 * one, there is no button; each photo shown after that asks for it again.
 */
export const LazyMediaAlbumsControl: FC<Props> = (props) => {
  const [phase, setPhase] = useState<'loading' | 'shown' | 'failed'>(() =>
    isPreloaded() ? 'shown' : 'loading'
  )
  useEffect(() => {
    if (phase !== 'loading') return
    let isCurrent = true
    void preload().then(() => {
      if (isCurrent) setPhase(isPreloaded() ? 'shown' : 'failed')
    })
    return () => {
      isCurrent = false
    }
  }, [phase])

  if (phase === 'loading') return <MediaAlbumsPillSkeleton />
  return phase === 'shown' ? <LoadedControl {...props} /> : null
}
