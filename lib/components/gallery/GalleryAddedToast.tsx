'use client'

import { Check } from 'lucide-react'
import { FC, useId } from 'react'

import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'

interface Props {
  /** A new id starts the wait again. */
  id: number
  message: string
  /**
   * The one action beside the message, e.g. "Post them". When it cannot be
   * taken, `disabled` shows why in `hint` (e.g. "Up to 4 per post").
   */
  action?: {
    label: string
    onSelect: () => void
    disabled?: boolean
    hint?: string
  }
  onDismiss: () => void
  durationMs?: number
}

export const GALLERY_ADDED_TOAST_DURATION_MS = 12_000

/**
 * The message that floats at the bottom of the page after photos were added
 * to the gallery: "N added to your gallery." with a "Post them" action. The
 * toast has no live region of its own: one that mounts with its text is often
 * not announced, so the page keeps a region mounted and puts the message (and
 * why the action is off) in it. The toast waits while the pointer or focus is
 * on it, so the action is never taken away mid-reach.
 */
export const GalleryAddedToast: FC<Props> = ({
  id,
  message,
  action,
  onDismiss,
  durationMs = GALLERY_ADDED_TOAST_DURATION_MS
}) => {
  const hintId = useId()

  return (
    <Toast
      data-testid="gallery-added-toast"
      resetKey={id}
      durationMs={durationMs}
      onDismiss={onDismiss}
      icon={
        <Check className="text-primary size-4 shrink-0" aria-hidden="true" />
      }
    >
      <span className="min-w-0 break-words">{message}</span>
      {action ? (
        <>
          <button
            type="button"
            disabled={action.disabled}
            aria-describedby={
              action.disabled && action.hint ? hintId : undefined
            }
            onClick={action.onSelect}
            className={TOAST_ACTION_CLASS}
          >
            {action.label}
          </button>
          {action.disabled && action.hint ? (
            <span id={hintId} className="text-muted-foreground shrink-0">
              {action.hint}
            </span>
          ) : null}
        </>
      ) : null}
    </Toast>
  )
}
