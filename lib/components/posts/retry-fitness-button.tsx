'use client'

import { RefreshCw } from 'lucide-react'
import { FC, MouseEvent, useCallback, useState } from 'react'

import { retryFitnessProcessing } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type { Status } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'

import { FitnessProcessingProgress } from './fitness-processing-progress'

// `failed`: the job threw and gave up. `stuck`: the file is still marked
// `processing` long after its worker died mid-run. The two `map-*` variants
// are degraded successes — the activity imported fine and only its route map
// is wrong — and each describes what the post actually looks like: no map
// (`missing`), or the previous map because the new one could not be made
// (`stale` — after a privacy change, that is the route the owner was trying to
// hide). All are retriable; the copy differs so the owner sees why.
export type FitnessRetryVariant =
  'failed' | 'stuck' | 'map-missing' | 'map-stale'

export const FITNESS_RETRY_COPY: Record<
  FitnessRetryVariant,
  { title: string; description: string }
> = {
  failed: {
    title: "Couldn't process this activity file",
    description: 'Your original file is safe. Try again.'
  },
  stuck: {
    title: 'Processing stopped before it finished',
    description: 'Your original file is safe. Try again.'
  },
  'map-missing': {
    title: 'The route map image is missing',
    description: 'Everything else in this activity is intact.'
  },
  'map-stale': {
    title: 'The route map image is out of date',
    description:
      "The new one couldn't be made, so this is the previous one. Everything else in this activity is intact."
  }
}

export const RETRY_FAILED_MESSAGE = 'Retry failed. Please try again.'

/**
 * Queues a retry of a status's fitness processing: whether one is being
 * queued, whether it was queued (the caller then shows the processing state),
 * and the error of the last attempt. `onSettled` hands the processing state's
 * result back: anything short of the retried job succeeding brings the retry
 * back so the owner can try again.
 */
export const useFitnessRetry = (
  statusId: string,
  variant: FitnessRetryVariant
) => {
  const [isRetrying, setIsRetrying] = useState(false)
  const [retryQueued, setRetryQueued] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isMapVariant = variant.startsWith('map-')

  const retry = useCallback(async () => {
    setIsRetrying(true)
    setError(null)
    try {
      await retryFitnessProcessing(statusId)
      setRetryQueued(true)
    } catch {
      setIsRetrying(false)
      setError(RETRY_FAILED_MESSAGE)
    }
  }, [statusId])

  const onSettled = useCallback(
    (refreshed: Status | null) => {
      const fitness = refreshed
        ? getOriginalStatus(refreshed).fitness
        : undefined
      // Keep the processing state on success while the page refreshes its
      // data; resetting here would flash the stale failure and its Retry.
      const succeeded =
        fitness?.processingStatus === 'completed' &&
        (!isMapVariant || !fitness.mapFailure)
      if (succeeded) return
      setRetryQueued(false)
      setIsRetrying(false)
    },
    [isMapVariant]
  )

  return { retry, isRetrying, retryQueued, error, onSettled }
}

interface Props {
  statusId: string
  variant?: FitnessRetryVariant
  /**
   * How a map note reads. `inline` (default) is the quiet line inside a feed
   * post's activity chip; `alert` is the standing `Alert` the activity page
   * shows in its section stack. Failed and stuck are always an `Alert`.
   */
  layout?: 'inline' | 'alert'
  className?: string
}

/**
 * The owner's retry for a fitness file that failed, got stuck, or lost its
 * route map. After a retry is queued it polls the job in place, so the post
 * resolves itself instead of leaving a static "queued" line until a reload.
 */
export const RetryFitnessButton: FC<Props> = ({
  statusId,
  variant = 'failed',
  layout = 'inline',
  className
}) => {
  const { retry, isRetrying, retryQueued, error, onSettled } = useFitnessRetry(
    statusId,
    variant
  )
  const isMapVariant = variant.startsWith('map-')
  const copy = FITNESS_RETRY_COPY[variant]

  if (retryQueued) {
    // A map-only retry re-renders the map, so it starts at `processing`.
    return (
      <div className={className}>
        <FitnessProcessingProgress
          statusId={statusId}
          initialProcessingStatus={isMapVariant ? 'processing' : 'pending'}
          onSettled={onSettled}
        />
      </div>
    )
  }

  // The feed chip sits inside a link-like card: keep the click from reaching
  // a parent handler or following a parent link.
  const handleClick = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    void retry()
  }

  // A missing or stale map is a degraded success, not a failed post: in a feed
  // it is a quiet note with the retry beside it, not an alert.
  if (isMapVariant && layout === 'inline') {
    return (
      <div
        className={cn(
          'mt-2 flex flex-wrap items-center gap-2 text-muted-foreground',
          className
        )}
      >
        <span>
          {copy.title}. {copy.description}
        </span>
        <button
          type="button"
          className={cn(
            'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium',
            'text-muted-foreground hover:bg-muted hover:text-foreground transition-colors',
            isRetrying && 'pointer-events-none opacity-50'
          )}
          disabled={isRetrying}
          onClick={handleClick}
        >
          <RefreshCw className={cn('size-3', isRetrying && 'animate-spin')} />
          Retry
        </button>
        {error && (
          <span role="alert" className="text-xs text-destructive-text">
            {error}
          </span>
        )}
      </div>
    )
  }

  return (
    <FitnessRetryAlert
      className={className}
      variant={variant}
      isRetrying={isRetrying}
      error={error}
      onRetry={handleClick}
    />
  )
}

/**
 * The owner's failure as a standalone `Alert` with its Retry. The post or page
 * is rendered with the failure already in it, so the alert is standing content
 * (`live={false}`); the failure of a retry attempt is the news, and announces
 * itself.
 */
export const FitnessRetryAlert: FC<{
  variant: FitnessRetryVariant
  isRetrying: boolean
  error: string | null
  onRetry: (event: MouseEvent) => void
  className?: string
}> = ({ variant, isRetrying, error, onRetry, className }) => {
  const copy = FITNESS_RETRY_COPY[variant]
  return (
    <Alert
      className={className}
      tone={
        variant.startsWith('map-')
          ? 'info'
          : variant === 'stuck'
            ? 'warning'
            : 'error'
      }
      live={false}
      title={copy.title}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isRetrying}
          onClick={onRetry}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn(isRetrying && 'animate-spin')}
          />
          Retry
        </Button>
      }
    >
      {copy.description}
      {error ? (
        <span role="alert" className="block text-destructive-text">
          {error}
        </span>
      ) : null}
    </Alert>
  )
}
