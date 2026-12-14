'use client'

import { Check } from 'lucide-react'
import { FC, useEffect, useState } from 'react'

import {
  ALBUM_TOAST_DURATION_MS,
  type AlbumToast
} from '@/lib/components/gallery/useMediaAlbums'
import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'
import { cn } from '@/lib/utils'

interface Props {
  toast: AlbumToast
  onDismiss: () => void
  durationMs?: number
  /** `dark` for a toast over the lightbox, whose backdrop is dark in both themes. */
  tone?: 'default' | 'dark'
  className?: string
}

/**
 * The "Added to …  Undo" message. It sits in the flow of the control that
 * raised it rather than floating over the page, so it stays inside a modal's
 * focus scope and a keyboard user can reach Undo; it is not a live region
 * itself (the control's always-present one reads the message), and it waits
 * while the pointer or focus is on it, so Undo is never taken away mid-reach.
 */
export const AlbumUndoToast: FC<Props> = ({
  toast,
  onDismiss,
  durationMs = ALBUM_TOAST_DURATION_MS,
  tone = 'default',
  className
}) => {
  // Undo is one-shot: once pressed the button stays (so focus is not dropped)
  // but does nothing until the next message replaces this one.
  const [undone, setUndone] = useState(false)

  useEffect(() => {
    setUndone(false)
  }, [toast.id])

  return (
    <Toast
      inline
      data-testid="album-toast"
      resetKey={toast.id}
      durationMs={durationMs}
      onDismiss={onDismiss}
      tone={tone}
      className={cn('gap-2 px-3 py-2', className)}
      icon={
        <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
      }
    >
      <span className="min-w-0 flex-1 break-words">{toast.message}</span>
      {toast.undo ? (
        <button
          type="button"
          aria-disabled={undone || undefined}
          onClick={() => {
            if (undone) return
            setUndone(true)
            toast.undo?.()
          }}
          className={cn(TOAST_ACTION_CLASS, 'relative pointer-coarse:min-w-10')}
        >
          Undo
        </button>
      ) : null}
    </Toast>
  )
}
