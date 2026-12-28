'use client'

import { useState } from 'react'

import {
  DraftConflictError,
  announceDraftsChanged,
  deleteDraftAndOwnedMedia,
  getDraft
} from '@/lib/client/drafts'
import { SAVED_NOTE_MS } from '@/lib/components/drafts/PlainDraftsNote'
import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'

interface Props {
  draftId: string
  /** The revision that was kept: a later one means another tab edited it. */
  revision: number
  accountId: string
  actorId: string
  /** A post waiting to send when back online, not a plain draft. */
  queued?: boolean
  onDismiss: () => void
}

/**
 * Shown when a reply or quote that has text is closed: the text stays in
 * Drafts. Discard deletes the draft and any media only it uploaded. It hides
 * itself, so the Drafts page's Delete is never the only other way out.
 */
export function SavedToDraftsNote({
  draftId,
  revision,
  accountId,
  actorId,
  queued = false,
  onDismiss
}: Props) {
  const [status, setStatus] = useState<'failed' | 'changed' | null>(null)

  const discard = async () => {
    try {
      const draft = await getDraft(draftId)
      if (draft) {
        // A stale Discard must not delete another tab's newer text.
        if (draft.revision !== revision) {
          setStatus('changed')
          return
        }
        await deleteDraftAndOwnedMedia(draft)
      }
      announceDraftsChanged(accountId, actorId, draftId)
      onDismiss()
    } catch (error) {
      setStatus(error instanceof DraftConflictError ? 'changed' : 'failed')
    }
  }

  return (
    <Toast
      role="status"
      // A new status restarts the wait: Discard unmounts on 'changed', and
      // Firefox and Safari fire no blur for a removed button, so the toast
      // would stay paused until dismissed.
      resetKey={`${draftId}:${revision}:${status ?? ''}`}
      durationMs={SAVED_NOTE_MS}
      onDismiss={onDismiss}
      dismissLabel="Dismiss notification"
    >
      <span className="font-medium">
        {status === 'failed'
          ? 'Couldn’t discard. Try again.'
          : status === 'changed'
            ? 'Changed in another tab'
            : queued
              ? "Will send when you're back online"
              : 'Saved to Drafts'}
      </span>
      {status === 'changed' ? null : (
        <button
          type="button"
          onClick={() => void discard()}
          className={TOAST_ACTION_CLASS}
        >
          Discard
        </button>
      )}
    </Toast>
  )
}
