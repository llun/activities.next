'use client'

import { RefreshCw } from 'lucide-react'
import { FC, useCallback, useState } from 'react'

import { retryFitnessProcessing } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import type { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'

import { FitnessProcessingProgress } from './fitness-processing-progress'

interface Props {
  statusId: string
  // `failed`: the job threw and gave up. `stuck`: the file is still marked
  // `processing` long after its worker died mid-run. The two `map-*` variants
  // are degraded successes — the activity imported fine and only its route map
  // is wrong — so they read as notes rather than errors, and each describes what
  // the post actually looks like: no map (`missing`), or the previous map
  // because the new one could not be made (`stale` — after a privacy change,
  // that is the route the owner was trying to hide).
  // All are retriable; the copy differs so the owner sees why.
  variant?: 'failed' | 'stuck' | 'map-missing' | 'map-stale'
}

const LEAD_TEXT: Record<NonNullable<Props['variant']>, string> = {
  failed: 'Processing failed. The original activity file is still available.',
  stuck:
    'Processing is taking longer than expected. The original activity file is still available.',
  'map-missing':
    'The route map image could not be generated. Everything else in this activity is intact.',
  'map-stale':
    'The route map image could not be updated, so this is the previous one. Everything else in this activity is intact.'
}

export const RetryFitnessButton: FC<Props> = ({
  statusId,
  variant = 'failed'
}) => {
  const [isRetrying, setIsRetrying] = useState(false)
  const [retryQueued, setRetryQueued] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isMapVariant = variant.startsWith('map-')

  const handleSettled = useCallback(
    (refreshed: Status | null) => {
      const fitness = refreshed
        ? getOriginalStatus(refreshed).fitness
        : undefined
      // Keep the progress bar on success while the parent refreshes its data;
      // resetting here would flash the stale failure notice and Retry button.
      const succeeded =
        fitness?.processingStatus === 'completed' &&
        (!isMapVariant || !fitness.mapFailure)
      if (succeeded) return
      setRetryQueued(false)
      setIsRetrying(false)
    },
    [isMapVariant]
  )

  if (retryQueued) {
    // The retried job runs in the background; poll it here so the post resolves
    // itself instead of leaving a static "queued" line until a reload. A
    // map-only retry re-renders the map, so it starts at `processing`.
    return (
      <FitnessProcessingProgress
        statusId={statusId}
        initialProcessingStatus={
          variant.startsWith('map-') ? 'processing' : 'pending'
        }
        onSettled={handleSettled}
      />
    )
  }

  const retryButton = (
    <button
      className={cn(
        'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium',
        'text-muted-foreground hover:bg-muted hover:text-foreground transition-colors',
        isRetrying && 'pointer-events-none opacity-50'
      )}
      disabled={isRetrying}
      onClick={async (e) => {
        e.stopPropagation()
        e.preventDefault()
        setIsRetrying(true)
        setError(null)
        try {
          await retryFitnessProcessing(statusId)
          setRetryQueued(true)
        } catch {
          setIsRetrying(false)
          setError('Retry failed. Please try again.')
        }
      }}
    >
      <RefreshCw className={cn('size-3', isRetrying && 'animate-spin')} />
      Retry
    </button>
  )

  // A missing or stale map is a degraded success, not a failed post: a quiet
  // note with the retry beside it, not an alert.
  if (variant.startsWith('map-')) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-muted-foreground">
        <span>{LEAD_TEXT[variant]}</span>
        {retryButton}
        {error && (
          <span role="alert" className="text-xs text-destructive-text">
            {error}
          </span>
        )}
      </div>
    )
  }

  // The post is rendered with the failure already in it, so the alert is
  // standing content (`live={false}`); the failure of a retry attempt is the
  // news, and announces itself.
  return (
    <Alert
      className="mt-2"
      tone={variant === 'stuck' ? 'warning' : 'error'}
      live={false}
      title={LEAD_TEXT[variant]}
      action={retryButton}
    >
      {error ? (
        <span role="alert" className="text-destructive-text">
          {error}
        </span>
      ) : null}
    </Alert>
  )
}
