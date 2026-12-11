'use client'

import { RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { retryFitnessImportBatch, retryFitnessProcessing } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type {
  UnfinishedFileState,
  UnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'

export interface UnfinishedActivity {
  id: string
  fileName: string
  /** Never `refused`: a refused recording is not an activity waiting to count. */
  state: Exclude<UnfinishedFileState, 'refused'>
  retry: UnfinishedRetryTarget | null
}

interface Props {
  /** The newest of them, up to the page's limit. */
  activities: UnfinishedActivity[]
  /** How many there are in all, past the limit too. */
  total?: number
  /** The viewer has no counted activity yet, so this is their first. */
  isFirst?: boolean
}

const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five'] as const
const countWord = (count: number) => NUMBER_WORDS[count] ?? String(count)
const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1)

const joinParts = (parts: string[]) =>
  parts.length <= 1
    ? parts.join('')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

const countByState = (activities: UnfinishedActivity[]) => ({
  failed: activities.filter((activity) => activity.state === 'failed').length,
  stuck: activities.filter((activity) => activity.state === 'stuck').length,
  processing: activities.filter((activity) => activity.state === 'processing')
    .length
})

const SINGLE_SENTENCE: Record<UnfinishedActivity['state'], string> = {
  failed: 'couldn’t be processed',
  stuck: 'stopped while processing',
  processing: 'is still processing'
}

const RETRY_CONCURRENCY = 4

const retryKey = (target: UnfinishedRetryTarget) =>
  target.kind === 'batch'
    ? `batch:${target.batchId}`
    : `status:${target.statusId}`

/**
 * The fitness overview's standing notice for activities it does not count yet:
 * blue while they are only processing, amber with Retry once one failed or
 * stopped. It is part of the page as loaded, so it does not announce itself.
 */
export const UnfinishedActivitiesNotice: FC<Props> = ({
  activities,
  total: totalProp,
  isFirst = false
}) => {
  const router = useRouter()
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)

  if (activities.length === 0) return null

  const counts = countByState(activities)
  const needsAttention = counts.failed + counts.stuck > 0
  const total = Math.max(totalProp ?? 0, activities.length)
  // Past the limit, the listed ones are only some of them.
  const partial = total > activities.length
  const single = total === 1 ? activities[0] : null

  const targets = Array.from(
    new Map(
      activities
        .map((activity) => activity.retry)
        .filter((target): target is UnfinishedRetryTarget => target !== null)
        .map((target) => [retryKey(target), target])
    ).values()
  )

  const handleRetry = async () => {
    if (retrying) return
    setRetrying(true)
    setRetryError(null)
    // A few at a time: after a large import fails there can be hundreds.
    const results: PromiseSettledResult<unknown>[] = []
    for (let start = 0; start < targets.length; start += RETRY_CONCURRENCY) {
      results.push(
        ...(await Promise.allSettled(
          targets.slice(start, start + RETRY_CONCURRENCY).map((target) =>
            target.kind === 'batch'
              ? // As on Files: the original visibility is not stored on the
                // file, so a retried manual upload is never made more public.
                retryFitnessImportBatch(target.batchId, 'private')
              : retryFitnessProcessing(target.statusId)
          )
        ))
      )
    }
    setRetrying(false)
    if (results.some((result) => result.status === 'rejected')) {
      setRetryError(
        'Some activities couldn’t be retried. Try again from Files.'
      )
    }
    router.refresh()
  }

  const reviewLink = (
    <Button variant="outline" size="sm" asChild>
      <Link href="/fitness/files">Review in Files</Link>
    </Button>
  )

  if (!needsAttention) {
    const title = single
      ? isFirst
        ? 'Your first activity is processing'
        : 'An activity is processing'
      : `${total} activities are processing`
    const body = single
      ? `${single.fileName} is being read. It shows up here when it finishes, usually within a minute.`
      : 'They show up here when they finish, usually within a minute.'
    return (
      <Alert tone="info" live={false} title={title} action={reviewLink}>
        {body}
      </Alert>
    )
  }

  const title = single
    ? 'An activity isn’t on your overview yet'
    : `${total} activities aren’t on your overview yet`
  const body = single
    ? `${single.fileName} ${SINGLE_SENTENCE[single.state]}. It’s counted here once it finishes.`
    : partial
      ? 'Some couldn’t be processed or stopped while processing. They’re counted here once they finish.'
      : `${capitalize(
          joinParts(
            [
              counts.failed
                ? `${countWord(counts.failed)} couldn’t be processed`
                : null,
              counts.stuck
                ? `${countWord(counts.stuck)} stopped while processing`
                : null,
              counts.processing
                ? `${countWord(counts.processing)} ${counts.processing === 1 ? 'is' : 'are'} still processing`
                : null
            ].filter((part): part is string => part !== null)
          )
        )}. They’re counted here once they finish.`

  return (
    <Alert
      tone="warning"
      live={false}
      title={title}
      action={
        <div className="flex flex-wrap gap-2">
          {targets.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRetry}
              disabled={retrying}
            >
              <RefreshCw aria-hidden="true" />
              {retrying ? 'Retrying…' : 'Retry'}
            </Button>
          ) : null}
          {reviewLink}
        </div>
      }
    >
      {body}
      {retryError ? (
        <span role="alert" className="text-destructive-text mt-1 block">
          {retryError}
        </span>
      ) : null}
    </Alert>
  )
}
