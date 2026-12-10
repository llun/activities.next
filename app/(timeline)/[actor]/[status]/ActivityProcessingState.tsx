'use client'

import { FileWarning, Hourglass } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, MouseEvent, useCallback } from 'react'

import {
  FitnessProcessingStageBar,
  getFitnessProcessingStageLabel,
  useFitnessProcessingPoll
} from '@/lib/components/posts/fitness-processing-progress'
import {
  FitnessRetryAlert,
  RetryScope,
  useFitnessRetry
} from '@/lib/components/posts/retry-fitness-button'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import type { Status, StatusNote } from '@/lib/types/domain/status'

type InFlightStatus = 'pending' | 'processing'

/**
 * Whether the activity page can show its map, figures and charts: the primary
 * file has finished processing. Until then the page shows
 * `ActivityProcessingState` in their place.
 */
export const isActivityReady = (status: StatusNote) =>
  status.fitness?.processingStatus === 'completed'

const ProcessingPanel: FC<{
  statusId: string
  initialProcessingStatus: InFlightStatus
  isOwner: boolean
  onSettled?: (refreshed: Status | null) => void
}> = ({ statusId, initialProcessingStatus, isOwner, onSettled }) => {
  const stage = useFitnessProcessingPoll({
    statusId,
    initialProcessingStatus,
    onSettled
  })
  return (
    <EmptyState
      icon={Hourglass}
      title={
        isOwner ? 'Processing your activity file' : 'Processing this activity'
      }
      className="mt-4"
    >
      <p>
        {isOwner
          ? 'The map, figures and charts appear here when it finishes, usually within a minute.'
          : 'Its map, figures and charts appear here when it finishes.'}
      </p>
      {/* The stage, for assistive tech; the bar shows the same thing. */}
      <p role="status" className="sr-only">
        {getFitnessProcessingStageLabel(stage)}
      </p>
      <FitnessProcessingStageBar stage={stage} className="mt-2 h-1 max-w-md" />
    </EmptyState>
  )
}

/**
 * The poll refreshes the page when the file settles, but a 404 (the post was
 * deleted or hidden from this viewer) only stops it. The feed has its own way
 * to drop the card; this page's panels (the first wait and a Retry's) have
 * nothing else, so they refresh to show what the viewer may see now.
 */
const useRefreshWhenGone = () => {
  const router = useRouter()
  return useCallback(
    (refreshed: Status | null) => {
      if (!refreshed) router.refresh()
    },
    [router]
  )
}

const OwnerFailure: FC<{
  statusId: string
  variant: 'failed' | 'stuck'
}> = ({ statusId, variant }) => {
  const { retry, isRetrying, retryQueued, error, onSettled, containerRef } =
    useFitnessRetry(statusId, variant)
  const refreshWhenGone = useRefreshWhenGone()
  const onRetrySettled = useCallback(
    (refreshed: Status | null) => {
      onSettled(refreshed)
      refreshWhenGone(refreshed)
    },
    [onSettled, refreshWhenGone]
  )
  return (
    <RetryScope containerRef={containerRef} retryQueued={retryQueued}>
      {retryQueued ? (
        <ProcessingPanel
          statusId={statusId}
          initialProcessingStatus="pending"
          isOwner
          onSettled={onRetrySettled}
        />
      ) : (
        <FitnessRetryAlert
          className="mt-4"
          variant={variant}
          isRetrying={isRetrying}
          error={error}
          onRetry={(event: MouseEvent) => {
            event.preventDefault()
            void retry()
          }}
        />
      )}
    </RetryScope>
  )
}

/**
 * What the activity page shows under the caption while its file is not ready:
 * a processing panel that polls and fills the page in place when the file is
 * done; for the owner, a failed or stuck file's Alert with its Retry (which
 * turns back into the processing panel); for everyone else, a quiet note.
 */
export const ActivityProcessingState: FC<{
  status: StatusNote
  isOwner: boolean
}> = ({ status, isOwner }) => {
  const refreshWhenGone = useRefreshWhenGone()
  const fitness = status.fitness
  if (!fitness || isActivityReady(status)) return null

  const isStuck = Boolean(fitness.processingStuck)
  const processingStatus = fitness.processingStatus ?? 'pending'

  if (
    !isStuck &&
    (processingStatus === 'pending' || processingStatus === 'processing')
  ) {
    return (
      <ProcessingPanel
        statusId={status.id}
        initialProcessingStatus={processingStatus}
        isOwner={isOwner}
        onSettled={refreshWhenGone}
      />
    )
  }

  if (isOwner) {
    return (
      <OwnerFailure
        statusId={status.id}
        variant={processingStatus === 'failed' ? 'failed' : 'stuck'}
      />
    )
  }

  return (
    <EmptyState
      icon={FileWarning}
      title="Activity details aren't available"
      className="mt-4"
    >
      The file for this activity couldn&apos;t be processed.
    </EmptyState>
  )
}
