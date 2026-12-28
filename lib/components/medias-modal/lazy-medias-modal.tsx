'use client'

import dynamic from 'next/dynamic'
import { ComponentProps, FC, useEffect, useState } from 'react'

import {
  createPreloadable,
  runWhenIdle
} from '@/lib/components/lazy/createPreloadable'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'

const loadMediasModal = () =>
  import('@/lib/components/medias-modal/medias-modal').then(
    (module) => module.MediasModal
  )

// `ssr: false` is safe: the viewer opens on a press and never renders on the
// server.
const DynamicMediasModal = dynamic(loadMediasModal, { ssr: false })

// Renders synchronously once preloaded; see `createPreloadable`.
const { Component: LoadedMediasModal, preload } = createPreloadable(
  loadMediasModal,
  DynamicMediasModal
)

/**
 * The photo viewer for surfaces in a page's first load (feeds, a profile's
 * cover): its code arrives once the page is idle, or at the first press on a
 * photo if that comes sooner. It mounts at the first open and stays, so it
 * fades out and hands focus back when it closes.
 */
export const MediasModal: FC<ComponentProps<typeof LoadedMediasModal>> = (
  props
) => {
  const [hasOpened, setHasOpened] = useState(false)
  if (props.medias && !hasOpened) setHasOpened(true)

  useEffect(() => runWhenIdle(preloadMediasModal), [])

  if (!hasOpened) return null
  return (
    // Pinned to the screen: the viewer sits after a whole feed, far from the
    // photo that was pressed.
    <LazyChunkBoundary className="fixed inset-x-4 bottom-[calc(1.25rem+var(--new-post-fab-clearance,0px))] z-50 md:left-auto md:w-96">
      <LoadedMediasModal {...props} />
    </LazyChunkBoundary>
  )
}

export const preloadMediasModal = () => preload()
