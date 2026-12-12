'use client'

import { X } from 'lucide-react'
import { FC, useEffect } from 'react'

import type { Status } from '@/lib/types/domain/status'

export interface ReplyToastProps {
  status: Status
  onDismiss: () => void
  onViewReply: (status: Status) => void
  duration?: number
  /** What happened, e.g. "Posted" for a new post. */
  label?: string
  /** The link to the post, e.g. "View post". */
  actionLabel?: string
}

export const ReplyToast: FC<ReplyToastProps> = ({
  status,
  onDismiss,
  onViewReply,
  duration = 6000,
  label = 'Reply posted',
  actionLabel = 'View reply'
}) => {
  useEffect(() => {
    if (duration <= 0) return
    const timer = setTimeout(() => {
      onDismiss()
    }, duration)
    return () => clearTimeout(timer)
  }, [duration, onDismiss])

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-5 bottom-[calc(1.25rem+var(--new-post-fab-clearance,0px))] z-50 flex items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg"
    >
      <span className="font-medium">{label}</span>
      <button
        type="button"
        onClick={() => onViewReply(status)}
        className="font-semibold text-primary-text hover:underline focus:outline-none"
      >
        {actionLabel}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="ml-1 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      >
        <X className="size-4" />
      </button>
    </div>
  )
}
