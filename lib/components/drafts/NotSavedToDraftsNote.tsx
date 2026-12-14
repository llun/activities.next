'use client'

import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'

/**
 * Shown instead when a closed reply or quote could not be kept: storage full or
 * blocked, a conflicted draft (another tab saved, locked or deleted it), a
 * sign-out in another tab, or a reopened draft whose bytes are still loading
 * (seeding). The note is the only place left that holds the text, so it stays
 * until dismissed. DraftsProvider imports
 * it statically (nothing here loads IndexedDB code), so it renders offline.
 */
export function NotSavedToDraftsNote({
  text,
  onDismiss
}: {
  text: string
  onDismiss: () => void
}) {
  const { copied, copy } = useCopyToClipboard()
  return (
    <Toast
      role="alert"
      onDismiss={onDismiss}
      dismissLabel="Dismiss notification"
    >
      <span className="font-medium">Couldn’t save to Drafts</span>
      {text ? (
        <button
          type="button"
          onClick={() => void copy(text)}
          className={TOAST_ACTION_CLASS}
        >
          {copied ? 'Copied' : 'Copy text'}
        </button>
      ) : null}
    </Toast>
  )
}
