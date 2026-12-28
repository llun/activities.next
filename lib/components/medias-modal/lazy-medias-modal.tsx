'use client'

import type { ComponentProps, FC } from 'react'
import { useEffect, useRef } from 'react'

import { LoadFailedAlert } from '@/lib/components/lazy/LoadFailedAlert'
import {
  createPreloadable,
  runWhenIdle
} from '@/lib/components/lazy/createPreloadable'
import { useLoadOnPress } from '@/lib/components/lazy/useLoadOnPress'
import type { MediasModal as MediasModalType } from '@/lib/components/medias-modal/medias-modal'

type Props = ComponentProps<typeof MediasModalType>

// No `next/dynamic` here: a failed one stays failed, while this one is asked
// for again at the next press. So nothing is drawn before the code is there.
const viewer = createPreloadable<Props>(
  () =>
    import('@/lib/components/medias-modal/medias-modal').then(
      (module) => module.MediasModal
    ),
  () => null
)

export const preloadMediasModal = () => viewer.preload()

/**
 * The photo viewer for surfaces in a page's first load (feeds, a profile's
 * cover): its code arrives once the page is idle, or at the first press on a
 * photo if that comes sooner. It mounts at the first open and stays, so it
 * fades out and hands focus back when it closes. A press whose code cannot
 * load is closed again with a message, and the next press tries once more.
 */
export const MediasModal: FC<Props> = (props) => {
  const { medias, onClosed } = props
  const { phase, dismiss } = useLoadOnPress(Boolean(medias), viewer, onClosed)
  const onClosedRef = useRef(onClosed)
  useEffect(() => {
    onClosedRef.current = onClosed
  })

  useEffect(() => runWhenIdle(preloadMediasModal), [])

  // The viewer closes on Escape itself once it is there.
  useEffect(() => {
    if (phase !== 'loading') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClosedRef.current()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [phase])

  if (phase === 'shown') return <viewer.Component {...props} />
  if (phase !== 'failed') return null
  return (
    // Pinned to the screen: this sits after a whole feed, far from the photo
    // that was pressed.
    <LoadFailedAlert
      className="fixed inset-x-4 bottom-[calc(1.25rem+var(--new-post-fab-clearance,0px))] z-50 md:left-auto md:w-96"
      onClose={dismiss}
    >
      Open the photo again, or reload the page.
    </LoadFailedAlert>
  )
}
