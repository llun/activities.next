'use client'

import { FC } from 'react'

import { TOAST_ACTION_CLASS, Toast } from '@/lib/components/surface/Toast'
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
}) => (
  <Toast
    role="status"
    resetKey={status.id}
    durationMs={duration}
    onDismiss={onDismiss}
    dismissLabel="Dismiss notification"
  >
    <span className="font-medium">{label}</span>
    <button
      type="button"
      onClick={() => onViewReply(status)}
      className={TOAST_ACTION_CLASS}
    >
      {actionLabel}
    </button>
  </Toast>
)
