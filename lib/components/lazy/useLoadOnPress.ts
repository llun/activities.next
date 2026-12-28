import { useCallback, useEffect, useRef, useState } from 'react'

import type { createPreloadable } from '@/lib/components/lazy/createPreloadable'

type Preloadable = Pick<
  ReturnType<typeof createPreloadable>,
  'preload' | 'isPreloaded'
>

/**
 * For an overlay whose code arrives at a press, when a failed load must neither
 * take the page down nor stay failed, as a `next/dynamic` one does. Render the
 * `createPreloadable` component while `phase` is `shown`, and a
 * `LoadFailedAlert` while it is `failed`. A failed press is closed again
 * through `onFailed`, so the next one asks for the code once more.
 */
export const useLoadOnPress = (
  isOpen: boolean,
  { preload, isPreloaded }: Preloadable,
  onFailed: () => void
) => {
  // Reads whether the code is loaded, which the React Compiler would cache.
  'use no memo'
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

  const onFailedRef = useRef(onFailed)
  useEffect(() => {
    onFailedRef.current = onFailed
  })
  const openerRef = useRef<Element | null>(null)

  useEffect(() => {
    if (phase !== 'loading') return
    let isCurrent = true
    void preload().then(() => {
      if (!isCurrent) return
      if (isPreloaded()) {
        setPhase('shown')
        return
      }
      // Read now, not at the first press: another one may have come since.
      openerRef.current = document.activeElement
      setPhase('failed')
      onFailedRef.current()
    })
    return () => {
      isCurrent = false
    }
  }, [phase, preload, isPreloaded])

  /** Takes the message away; what was pressed is no longer there. */
  const reset = useCallback(
    () => setPhase((current) => (current === 'failed' ? 'idle' : current)),
    []
  )
  /** Closes the message and hands focus back to what was pressed. */
  const dismiss = useCallback(() => {
    reset()
    if (openerRef.current instanceof HTMLElement) openerRef.current.focus()
  }, [reset])

  return { phase, reset, dismiss }
}
