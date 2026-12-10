'use client'

import { useRouter } from 'next/navigation'
import { FC, useEffect, useRef, useState } from 'react'

import {
  ApiRequestError,
  getFitnessProcessingState,
  getStatusForWeb
} from '@/lib/client'
import { publishRefreshedStatus } from '@/lib/client/refreshedStatuses'
import { Progress } from '@/lib/components/ui/progress'
import type { Status } from '@/lib/types/domain/status'

type ProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed'

interface PollOptions {
  statusId: string
  initialProcessingStatus: ProcessingStatus
  onSettled?: (refreshed: Status | null) => void
}

// A single fitness file is processed by one async job (parse, figures, then
// the map), so there is no real percentage to report. The bar only says which
// of the two stages the file is in; the words say what that stage is, and the
// bar is hidden from assistive tech (the polite status line carries it).
const STAGES: Record<
  Extract<ProcessingStatus, 'pending' | 'processing'>,
  { label: string; percent: number }
> = {
  pending: { label: 'Waiting to process', percent: 25 },
  processing: { label: 'Processing the file', percent: 70 }
}

const isInFlight = (
  status: ProcessingStatus
): status is 'pending' | 'processing' =>
  status === 'pending' || status === 'processing'

/**
 * How long to wait before the next poll, from how long this card has been
 * waiting: quick while a job usually finishes, then slower so a long import
 * does not keep a tab busy.
 */
export const getFitnessPollDelayMs = (elapsedMs: number): number => {
  if (elapsedMs < 60_000) return 3_000
  if (elapsedMs < 300_000) return 10_000
  return 30_000
}

/**
 * Polls a status's fitness file while it is queued or processing, and returns
 * the stage it is in. Once the file is finished, failed, stuck or gone it
 * publishes the refreshed status for the feeds, refreshes the page and calls
 * `onSettled` once.
 */
export const useFitnessProcessingPoll = ({
  statusId,
  initialProcessingStatus,
  onSettled
}: PollOptions): Extract<ProcessingStatus, 'pending' | 'processing'> => {
  const router = useRouter()
  const [status, setStatus] = useState<ProcessingStatus>(
    initialProcessingStatus
  )
  const onSettledRef = useRef(onSettled)

  useEffect(() => {
    onSettledRef.current = onSettled
  }, [onSettled])

  useEffect(() => {
    // Gate on the initial prop, not the reactive `status`, so a poll's
    // setStatus() (which advances the label) does not tear down and reschedule
    // the poll loop. The loop self-terminates on a terminal/stuck response.
    if (!isInFlight(initialProcessingStatus)) return

    let active = true
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    const schedule = () => {
      if (!active || document.hidden) return
      timer = setTimeout(poll, getFitnessPollDelayMs(Date.now() - startedAt))
    }

    const onVisibilityChange = () => {
      if (!active) return
      clearTimer()
      if (document.hidden) return
      if (!inFlight) void poll()
    }

    const stop = () => {
      active = false
      clearTimer()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }

    const poll = async () => {
      if (!active || inFlight) return
      inFlight = true
      try {
        const next = await getFitnessProcessingState(statusId)
        if (!active) return

        // No fitness file (e.g. deleted) or a terminal/stranded state: re-render
        // the post from the server so it shows the finished card or a retry
        // instead of this spinner. Stop polling without rescheduling.
        if (
          !next ||
          next.processingStatus === 'completed' ||
          next.processingStatus === 'failed' ||
          next.processingStuck
        ) {
          let refreshed: Status | null = null
          if (next) {
            // The feeds hold their own copy of the status, so a refresh alone
            // leaves the card at "Generating route map…". Publish the finished
            // body for them to take in place. A thrown fetch falls into the
            // outer catch and keeps polling; a 404 returns null and stops.
            refreshed = await getStatusForWeb(statusId)
            if (!active) return
            if (refreshed) publishRefreshedStatus(refreshed)
          }
          if (!active) return
          stop()
          router.refresh()
          onSettledRef.current?.(refreshed)
          return
        }

        setStatus(next.processingStatus)
      } catch (error) {
        // A 404 means the status is gone or hidden from the viewer; nothing
        // left to wait for. Any other failure is transient — keep polling.
        if (error instanceof ApiRequestError && error.status === 404) {
          if (!active) return
          stop()
          onSettledRef.current?.(null)
          return
        }
      } finally {
        inFlight = false
      }

      schedule()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    schedule()

    return stop
  }, [statusId, initialProcessingStatus, router])

  return isInFlight(status) ? status : 'processing'
}

/** The stage bar: which of the two stages the file is in, not a percentage. */
export const FitnessProcessingStageBar: FC<{
  stage: Extract<ProcessingStatus, 'pending' | 'processing'>
  className?: string
}> = ({ stage, className }) => (
  <Progress
    aria-hidden="true"
    value={STAGES[stage].percent}
    className={className}
  />
)

export const getFitnessProcessingStageLabel = (
  stage: Extract<ProcessingStatus, 'pending' | 'processing'>
) => STAGES[stage].label

/** The processing line inside a post's activity chip, as the feeds show it. */
export const FitnessProcessingProgress: FC<PollOptions> = (props) => {
  const stage = useFitnessProcessingPoll(props)

  return (
    <div
      className="mt-2 flex flex-col gap-1.5"
      role="status"
      aria-live="polite"
    >
      <div className="text-muted-foreground">{STAGES[stage].label}…</div>
      <FitnessProcessingStageBar stage={stage} className="h-1" />
    </div>
  )
}
