'use client'

import { Toast } from '@/lib/components/surface/Toast'

export const SAVED_NOTE_MS = 6_000

/**
 * Stands in for a note about Drafts whose code could not load, offline above
 * all: what happened to the post is said, only the note's action is missing.
 */
export function PlainDraftsNote({
  text,
  resetKey,
  onDismiss
}: {
  text: string
  resetKey: unknown
  onDismiss: () => void
}) {
  return (
    <Toast
      role="status"
      resetKey={resetKey}
      durationMs={SAVED_NOTE_MS}
      onDismiss={onDismiss}
      dismissLabel="Dismiss notification"
    >
      <span className="font-medium">{text}</span>
    </Toast>
  )
}
