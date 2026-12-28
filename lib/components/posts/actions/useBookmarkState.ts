'use client'

import { useEffect, useState } from 'react'

import { bookmarkStatus, undoBookmarkStatus } from '@/lib/client'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import { useDismissingError } from '@/lib/components/posts/actions/actionButtonShared'
import { withBookmarkChange } from '@/lib/components/posts/statusArray'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'

export interface BookmarkState {
  isBookmarked: boolean
  isLoading: boolean
  error: string | null
  /** "Save post" / "Remove from saved" — the button's label and the menu item's. */
  label: string
  toggle: () => Promise<void>
  /** Something else bookmarked the post (filing it into a folder). */
  markBookmarked: () => void
}

/**
 * "Save post" / "Remove from saved", naming the post when the row's buttons act on
 * different ones ("Bookmark the first post").
 */
export const getBookmarkLabel = (
  isBookmarked: boolean,
  targetLabel?: string
): string => {
  if (!targetLabel) return isBookmarked ? 'Remove from saved' : 'Save post'
  return isBookmarked
    ? `Remove ${targetLabel} from saved`
    : `Save ${targetLabel}`
}

interface UseBookmarkStateParams {
  status: StatusNote | StatusPoll
  onBookmarkChanged?: (
    status: StatusNote | StatusPoll,
    isBookmarked: boolean
  ) => void
}

/**
 * Whether the viewer has bookmarked this status, owned by the action row rather
 * than the button. A post narrow enough to collapse its bar renders the
 * bookmark as a ⋯ menu item instead of a button, and the two must be the same
 * state: otherwise bookmarking on a wide window and then narrowing it would
 * show the menu offering "Save post" for a status that already is one.
 */
export const useBookmarkState = ({
  status,
  onBookmarkChanged
}: UseBookmarkStateParams): BookmarkState => {
  const [isBookmarked, setIsBookmarked] = useState<boolean>(
    status.isActorBookmarked
  )
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useDismissingError()

  useEffect(() => {
    setIsBookmarked(status.isActorBookmarked)
    setError(null)
  }, [status.isActorBookmarked, setError])

  const toggle = async () => {
    if (isLoading) return

    setIsLoading(true)
    setError(null)
    try {
      const nextIsBookmarked = !isBookmarked
      const success = isBookmarked
        ? await undoBookmarkStatus({ statusId: status.id })
        : await bookmarkStatus({ statusId: status.id })

      if (!success) {
        setError(
          isBookmarked
            ? 'Failed to remove from saved. Please try again.'
            : 'Failed to save post. Please try again.'
        )
        return
      }

      updateListPlaces(status.id, (target) =>
        withBookmarkChange(target, nextIsBookmarked)
      )
      setIsBookmarked(nextIsBookmarked)
      onBookmarkChanged?.(status, nextIsBookmarked)
    } catch {
      setError(
        isBookmarked
          ? 'Failed to remove from saved. Please try again.'
          : 'Failed to save post. Please try again.'
      )
    } finally {
      setIsLoading(false)
    }
  }

  return {
    isBookmarked,
    isLoading,
    error,
    label: getBookmarkLabel(isBookmarked),
    toggle,
    markBookmarked: () => {
      setIsBookmarked(true)
      setError(null)
    }
  }
}
