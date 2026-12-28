'use client'

import { FC, MouseEvent, ReactNode, useMemo } from 'react'

import { preloadFitnessStatusDetail } from '@/app/(timeline)/[actor]/[status]/fitnessStatusDetailChunk'
import type { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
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
  // An activity opens into its own large view, in every processing state:
  // fetch that code as soon as the reader shows intent, so it is ready when the
  // page commits.
  const original = getOriginalStatus(status)
  const preload =
    'fitness' in original && original.fitness
      ? preloadFitnessStatusDetail
      : undefined

  if (!href) {
    return (
      <button
        type="button"
        data-open-post=""
        className={className}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        onPointerEnter={preload}
        onPointerDown={preload}
        onFocus={preload}
        onClick={() => {
          preload?.()
          onOpenStatus(status)
        }}
      >
        {children}
      </button>
    )
  }

  return (
    <a
      href={href}
      data-open-post=""
      className={className}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      onPointerEnter={preload}
      onPointerDown={preload}
      onFocus={preload}
      onClick={(event) => {
        preload?.()
        if (!isPlainClick(event)) return
        event.preventDefault()
        onOpenStatus(status)
      }}
    >
      {children}
    </a>
  )
}
