'use client'

import { AlertTriangle, RotateCw } from 'lucide-react'
import { FC, useState } from 'react'

import { retryBlueskyCrosspost } from '@/lib/client'
import { badgeVariants } from '@/lib/components/ui/badge'
import type { StatusNote } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'

interface Props {
  statusId: string
  crosspost: NonNullable<StatusNote['blueskyCrosspost']>
}

/**
 * On the author's own card, a Bluesky copy that failed: a warning chip in the
 * slot "Also on Bluesky" takes once it is posted, with Retry beside it, so the
 * failure is seen without opening the post's menu. The crosspost state is
 * hydrated only for the post's author, so no one else ever sees it.
 */
export const CrosspostFailedChip: FC<Props> = ({ statusId, crosspost }) => {
  const [state, setState] = useState(crosspost.state)
  const [error, setError] = useState(crosspost.error)
  const [retrying, setRetrying] = useState(false)

  if (state === 'posted') return null

  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      const next = await retryBlueskyCrosspost(statusId)
      setState(next.state)
      setError(next.error)
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Couldn't retry posting to Bluesky."
      )
    } finally {
      setRetrying(false)
    }
  }

  if (state === 'pending') {
    return (
      <span
        role="status"
        className={cn(badgeVariants({ tone: 'gray' }), 'gap-1')}
      >
        Posting to Bluesky…
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={cn(badgeVariants({ tone: 'warning' }), 'gap-1')}
        title={error ?? undefined}
      >
        <AlertTriangle className="size-3" aria-hidden="true" />
        Not on Bluesky
        {error ? <span className="sr-only">: {error}</span> : null}
      </span>
      <button
        type="button"
        disabled={retrying}
        onClick={(event) => {
          event.stopPropagation()
          void retry()
        }}
        className="-my-2 inline-flex min-h-8 items-center gap-1 rounded-sm px-1 text-xs font-medium text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <RotateCw
          className={cn('size-3', retrying && 'animate-spin')}
          aria-hidden="true"
        />
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </span>
  )
}
