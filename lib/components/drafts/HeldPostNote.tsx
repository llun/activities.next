'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect } from 'react'

import { SAVED_NOTE_MS } from '@/lib/components/drafts/SavedToDraftsNote'
import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

interface Props {
  held: { state: HeldPost['state'] }
  onDismiss: () => void
}

/**
 * Shown when a post that was sent was kept back by a check: the composer let
 * go of it, and it is on the Drafts page until it goes out.
 */
export function HeldPostNote({ held, onDismiss }: Props) {
  const router = useRouter()
  const isOnDrafts = usePathname() === '/drafts'
  useEffect(() => {
    if (isOnDrafts) router.refresh()
  }, [held, isOnDrafts, router])

  return (
    <Toast
      role="status"
      resetKey={held}
      durationMs={SAVED_NOTE_MS}
      onDismiss={onDismiss}
      dismissLabel="Dismiss notification"
    >
      <span className="font-medium">
        {held.state === 'held'
          ? 'A moderator has to look at your post'
          : held.state === 'upheld' || held.state === 'failed'
            ? 'Your post was not published'
            : 'Your post is being checked'}
      </span>
      {isOnDrafts ? null : (
        <Link href="/drafts" className={TOAST_ACTION_CLASS} onClick={onDismiss}>
          View
        </Link>
      )}
    </Toast>
  )
}
