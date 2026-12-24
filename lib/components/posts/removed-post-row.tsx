'use client'

import { Loader2, Undo2 } from 'lucide-react'
import { FC, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@/lib/components/ui/button'
import { cn } from '@/lib/utils'

interface Props {
  /** What happened, as a sentence: "Removed from liked posts." */
  message: string
  /** Puts the post back (likes or saves it again); throws when it fails. */
  onUndo: () => Promise<void>
  /** Said in the row when Undo fails: "Couldn’t like it again." */
  failureMessage: string
  /**
   * The restored post's button that takes focus after a successful Undo (the
   * heart or the bookmark, by its `data-post-action`), since Undo itself goes.
   */
  restoreFocusTo: 'like' | 'bookmark'
  /**
   * The id of the list row this one stands in for (the row's own status, a
   * boost included): focus goes only to that row once it is back, never to
   * whichever post took its place.
   */
  rowStatusId: string
  className?: string
}

/** Moves focus that went with the row to the restored post's button. */
const focusRestored = (
  row: HTMLElement | null,
  list: HTMLElement | null,
  {
    rowStatusId,
    restoreFocusTo
  }: Pick<Props, 'rowStatusId' | 'restoreFocusTo'>,
  framesLeft = 5
) => {
  if (!list?.isConnected) return
  const restored = Array.from(list.children).find(
    (child) =>
      child instanceof HTMLElement && child.dataset.statusId === rowStatusId
  )
  // Not rendered yet: look again on the next frame, a few times. A post
  // that left the view (filed elsewhere) never comes back here.
  if (!restored) {
    if (framesLeft > 0) {
      requestAnimationFrame(() =>
        focusRestored(
          row,
          list,
          { rowStatusId, restoreFocusTo },
          framesLeft - 1
        )
      )
    }
    return
  }
  // Only take focus that went with the row; never pull it back from
  // somewhere the person moved to while Undo was running.
  const active = document.activeElement
  if (active && active !== document.body && !row?.contains(active)) {
    return
  }
  restored
    .querySelector<HTMLElement>(`[data-post-action="${restoreFocusTo}"]`)
    ?.focus()
}

/**
 * What a list of the viewer's own picks (Liked posts, Saved posts) shows in
 * place of a post they just took out of it: one muted row with Undo, kept
 * until they leave the page, so a slip of the thumb on the heart or bookmark
 * is one tap to put right.
 */
export const RemovedPostRow: FC<Props> = ({
  message,
  onUndo,
  failureMessage,
  restoreFocusTo,
  rowStatusId,
  className
}) => {
  const rowRef = useRef<HTMLDivElement>(null)
  const undoRef = useRef<HTMLButtonElement>(null)
  const messageId = useId()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  // The button that was pressed (the heart, the bookmark) went with the post:
  // focus that fell back to the page lands on Undo instead.
  useEffect(() => {
    const active = document.activeElement
    if (!active || active === document.body) undoRef.current?.focus()
  }, [])

  // The post can come back without Undo: liked again by a second press before
  // its unlike was answered. Focus that landed on Undo goes back to it too.
  useLayoutEffect(() => {
    const row = rowRef.current
    const list = row?.parentElement ?? null
    return () => {
      if (!row?.contains(document.activeElement)) return
      requestAnimationFrame(() =>
        focusRestored(row, list, { rowStatusId, restoreFocusTo })
      )
    }
  }, [rowStatusId, restoreFocusTo])

  const undo = async () => {
    if (pending) return
    setPending(true)
    setFailed(false)
    // Undo goes with the row: once the post is back in this list, move focus
    // to its button, so focus does not fall to the page.
    const row = rowRef.current
    const list = row?.parentElement ?? null
    try {
      await onUndo()
      focusRestored(row, list, { rowStatusId, restoreFocusTo })
    } catch {
      setFailed(true)
      setPending(false)
    }
  }

  return (
    <div
      ref={rowRef}
      data-slot="removed-post-row"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm text-muted-foreground',
        className
      )}
    >
      <span id={messageId} role="status">
        {message}
      </span>
      <Button
        ref={undoRef}
        type="button"
        variant="outline"
        size="sm"
        // Focus can land here as the row mounts, before a live region is
        // read: the description says what Undo undoes.
        aria-describedby={messageId}
        aria-busy={pending || undefined}
        aria-disabled={pending || undefined}
        onClick={() => void undo()}
      >
        {pending ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Undo2 aria-hidden="true" />
        )}
        Undo
      </Button>
      {failed ? (
        <span role="alert" className="w-full text-destructive-text">
          {failureMessage} Try again.
        </span>
      ) : null}
    </div>
  )
}
