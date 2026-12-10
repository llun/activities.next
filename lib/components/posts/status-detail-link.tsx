'use client'

import { FC, MouseEvent, ReactNode, useMemo } from 'react'

import type { Status } from '@/lib/types/domain/status'
import { getStatusDetailPathSync } from '@/lib/utils/getStatusDetailPathSync'

interface StatusDetailLinkProps {
  status: Status
  onOpenStatus: (status: Status) => void
  className?: string
  'aria-label'?: string
  'aria-describedby'?: string
  children: ReactNode
}

const isPlainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey

/**
 * A link to a post's detail page that opens through the feed's own
 * `onOpenStatus` on a plain click (so the open gets the pending feedback of
 * `useOpenStatusPath`), and behaves as an ordinary link otherwise: a modified
 * or middle click opens a new tab, and the address can be copied. A post with
 * no detail page (no actor) gets a button instead.
 */
export const StatusDetailLink: FC<StatusDetailLinkProps> = ({
  status,
  onOpenStatus,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  children
}) => {
  const href = useMemo(() => getStatusDetailPathSync(status), [status])

  if (!href) {
    return (
      <button
        type="button"
        className={className}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        onClick={() => onOpenStatus(status)}
      >
        {children}
      </button>
    )
  }

  return (
    <a
      href={href}
      className={className}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      onClick={(event) => {
        if (!isPlainClick(event)) return
        event.preventDefault()
        onOpenStatus(status)
      }}
    >
      {children}
    </a>
  )
}
