'use client'

import { FC } from 'react'

import type { ConnectionState } from '@/lib/client/connection'
import { Button } from '@/lib/components/ui/button'
import { BLUESKY_REPLY_QUEUE_DISABLED_REASON } from '@/lib/utils/blueskyText'

import { ADDING_LABEL, getSendButtonProps } from './usePreparingFiles'

/** Video and Bluesky replies and quotes are never queued. */
export const getQueueDisabledReason = (
  attachments: ReadonlyArray<{ mediaType: string }>,
  { blueskyReply = false }: { blueskyReply?: boolean } = {}
): string | undefined => {
  if (blueskyReply) {
    return BLUESKY_REPLY_QUEUE_DISABLED_REASON
  }
  return attachments.some((item) => item.mediaType.startsWith('video/'))
    ? "Videos stay as drafts. Post this when you're back online."
    : undefined
}

interface ButtonsProps {
  onSaveDraft: () => void
  onQueue: () => void
  /** Nothing to hand over yet, or a hand-off is running. */
  disabled: boolean
  /** Files are still being prepared: nothing can be handed over yet. */
  isAdding?: boolean
  /** Why "Send when online" is unavailable; shown by `OfflineSubmitCaption`. */
  queueDisabledReason?: string
  /** The id of the element carrying `queueDisabledReason`. */
  reasonId?: string
}

/**
 * Takes the place of Post while the connection is down: keep the post as a
 * draft, or let it go out by itself once back online. The unavailable queue
 * button stays focusable (`aria-disabled`), so its reason can be read.
 */
export const OfflineSubmitButtons: FC<ButtonsProps> = ({
  onSaveDraft,
  onQueue,
  disabled,
  isAdding = false,
  queueDisabledReason,
  reasonId
}) => (
  <>
    <Button
      {...getSendButtonProps(isAdding, disabled)}
      type="button"
      variant="outline"
      size="sm"
      onClick={onSaveDraft}
    >
      {isAdding ? ADDING_LABEL : 'Save draft'}
    </Button>
    <Button
      {...getSendButtonProps(isAdding, disabled)}
      type="button"
      size="sm"
      aria-disabled={isAdding || queueDisabledReason ? true : undefined}
      aria-describedby={queueDisabledReason ? reasonId : undefined}
      className={isAdding || queueDisabledReason ? 'opacity-50' : undefined}
      onClick={queueDisabledReason ? undefined : onQueue}
    >
      {isAdding ? ADDING_LABEL : 'Send when online'}
    </Button>
  </>
)

interface CaptionProps {
  state: Exclude<ConnectionState, 'online'>
  hasPoll: boolean
  queueDisabledReason?: string
  reasonId?: string
}

/**
 * Rendered under the toolbar row, not inside the button group. The state
 * ("You're offline." or "Can't reach the server.") is hidden wherever a
 * connection status strip already says it: at md+ always, and on a phone
 * page that shows the strip (globals.css keys on `data-offline-caption-state`).
 */
export const OfflineSubmitCaption: FC<CaptionProps> = ({
  state,
  hasPoll,
  queueDisabledReason,
  reasonId
}) => (
  <div className="mt-2 space-y-1 text-xs text-muted-foreground">
    <p>
      <span data-offline-caption-state="" className="md:hidden">
        {state === 'unreachable'
          ? "Can't reach the server. "
          : "You're offline. "}
      </span>
      Posts you choose to send will go out when you&apos;re back online, while
      this app is open.
      {hasPoll ? " The poll's duration starts when it's sent." : ''}
    </p>
    {queueDisabledReason ? <p id={reasonId}>{queueDisabledReason}</p> : null}
  </div>
)
