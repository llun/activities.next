'use client'

import { Check } from 'lucide-react'
import { FC } from 'react'

import { Toast } from '@/lib/components/surface/Toast'

interface Props {
  /** A new id starts the wait again (a second save while it is showing). */
  id: number
  onDismiss: () => void
  durationMs?: number
}

export const PROFILE_SAVED_TOAST_DURATION_MS = 8_000

export const PROFILE_SAVED_TITLE = 'Profile saved'
export const PROFILE_SAVED_MESSAGE =
  'Servers that follow you will show the change within a few minutes.'

/**
 * The message that floats at the bottom of the page after a save, in the
 * shape of `GalleryAddedToast`. It has no live region of its own, because one
 * that mounts with its text is often not announced: the editor keeps a polite
 * region mounted and puts the same words in it. The toast waits while the
 * pointer or focus is on it.
 */
export const ProfileSavedToast: FC<Props> = ({
  id,
  onDismiss,
  durationMs = PROFILE_SAVED_TOAST_DURATION_MS
}) => (
  <Toast
    data-testid="profile-saved-toast"
    resetKey={id}
    durationMs={durationMs}
    onDismiss={onDismiss}
    className="items-start sm:max-w-md"
    icon={
      <Check
        className="text-success-text mt-0.5 size-4 shrink-0"
        aria-hidden="true"
      />
    }
  >
    <span className="min-w-0 flex-1 break-words">
      <b className="block font-semibold">{PROFILE_SAVED_TITLE}</b>
      <span className="text-muted-foreground">{PROFILE_SAVED_MESSAGE}</span>
    </span>
  </Toast>
)
