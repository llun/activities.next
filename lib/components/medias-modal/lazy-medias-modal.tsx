'use client'

import type { ComponentProps, FC } from 'react'
import { useEffect, useRef, useState } from 'react'

import {
  createPreloadable,
  runWhenIdle
} from '@/lib/components/lazy/createPreloadable'
import type { MediasModal as MediasModalType } from '@/lib/components/medias-modal/medias-modal'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'

type Props = ComponentProps<typeof MediasModalType>

// No `next/dynamic` here: a failed one stays failed, while this one is asked
// for again at the next press. So nothing is drawn before the code is there.
const {
  Component: LoadedMediasModal,
  preload,
  isPreloaded
} = createPreloadable<Props>(
  () =>
    import('@/lib/components/medias-modal/medias-modal').then(
      (module) => module.MediasModal
    ),
  () => null
)

export const preloadMediasModal = () => preload()

/**
 * The photo viewer for surfaces in a page's first load (feeds, a profile's
 * cover): its code arrives once the page is idle, or at the first press on a
 * photo if that comes sooner. It mounts at the first open and stays, so it
 * fades out and hands focus back when it closes. A press whose code cannot
 * load is closed again with a message, and the next press tries once more.
 */
export const MediasModal: FC<Props> = (props) => {
  // Reads whether the code is loaded, which the React Compiler would cache.
  'use no memo'
  const { medias, onClosed } = props
  const isOpen = Boolean(medias)
  const [wasOpen, setWasOpen] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'shown' | 'failed'>(
    'idle'
  )
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen && phase !== 'shown') {
      setPhase(isPreloaded() ? 'shown' : 'loading')
    }
    if (!isOpen && phase === 'loading') setPhase('idle')
  }

  const onClosedRef = useRef(onClosed)
  useEffect(() => {
    onClosedRef.current = onClosed
  })
  const openerRef = useRef<Element | null>(null)

  useEffect(() => runWhenIdle(preloadMediasModal), [])

  useEffect(() => {
    if (phase !== 'loading') return
    openerRef.current = document.activeElement
    let isCurrent = true
    void preload().then(() => {
      if (!isCurrent) return
      if (isPreloaded()) {
        setPhase('shown')
        return
      }
      setPhase('failed')
      onClosedRef.current()
    })
    // The viewer closes on Escape itself once it is there.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClosedRef.current()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      isCurrent = false
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [phase])

  if (phase === 'shown') return <LoadedMediasModal {...props} />
  if (phase !== 'failed') return null
  return (
    // Pinned to the screen: this sits after a whole feed, far from the photo
    // that was pressed.
    <Alert
      title="Couldn't load"
      className="fixed inset-x-4 bottom-[calc(1.25rem+var(--new-post-fab-clearance,0px))] z-50 md:left-auto md:w-96"
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setPhase('idle')
            if (openerRef.current instanceof HTMLElement) {
              openerRef.current.focus()
            }
          }}
        >
          Close
        </Button>
      }
    >
      Open the photo again, or reload the page.
    </Alert>
  )
}
