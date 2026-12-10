'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  type FitnessRouteDataResponse,
  type InitialRouteData,
  getFitnessRouteData
} from '@/lib/client/fitnessRoutes'
import { ApiRequestError } from '@/lib/client/http'

export const ROUTE_DATA_ERROR_MESSAGE =
  'Could not load route and analysis data for this activity.'

/** The title of the activity page's one alert for a failed route load. */
export const ROUTE_FAILURE_TITLE =
  "Couldn't load the route and charts for this activity"

/**
 * A failed load is tried once more on its own after this long, before the page
 * says anything: most failures are a dropped connection or a cold server, and
 * a second try usually lands.
 */
export const ROUTE_DATA_SILENT_RETRY_MS = 1_000

/**
 * Whether a second try could answer differently: no answer at all, a
 * timeout, a rate limit or a server error. Any other 4xx says the same again.
 */
const isWorthRetrying = (error: unknown) =>
  !(error instanceof ApiRequestError) ||
  error.status >= 500 ||
  error.status === 408 ||
  error.status === 429

export interface ActivityRouteData {
  /** The payload for `fitnessFileId`, or null until it has loaded. */
  data: FitnessRouteDataResponse | null
  isLoading: boolean
  error: string | null
  /**
   * The load in flight, or the result on screen, is the answer to a Retry the
   * reader pressed on this recording, so focus may follow it.
   */
  afterRetry: boolean
  retry: () => void
}

/**
 * Route data for the recording on screen. Every section of the activity page
 * reads it (the map, the charts, the tables), so it loads as soon as there is
 * a recording, and again whenever another recording is picked. A response that
 * lands after the reader has moved to another recording is dropped.
 *
 * `initial` is what the page rendered with itself (the stored cache, read on
 * the server): the recording it covers starts loaded and is not fetched again,
 * so the map and charts are on screen with the page. Coming back to that
 * recording after picking another reuses it too, unless Retry was pressed on
 * that recording: Retry always fetches the recording it was pressed on.
 */
export const useActivityRouteData = (
  fitnessFileId: string | null | undefined,
  initial?: InitialRouteData | null
): ActivityRouteData => {
  // `retriedFileId`: the recording a reader's Retry was pressed on, while
  // that Retry is loading (`fileId` null) and on its result.
  const [state, setState] = useState<{
    fileId: string | null
    data: FitnessRouteDataResponse | null
    error: string | null
    retriedFileId: string | null
  }>(() =>
    initial && initial.fitnessFileId === fitnessFileId
      ? {
          fileId: initial.fitnessFileId,
          data: initial.data,
          error: null,
          retriedFileId: null
        }
      : { fileId: null, data: null, error: null, retriedFileId: null }
  )
  // Which recording Retry was last pressed on, and how often: a Retry on one
  // recording does not stop another from using the page's data.
  const [attempt, setAttempt] = useState<{
    fileId: string | null
    count: number
  }>({ fileId: null, count: 0 })
  // Read in the effect without re-running it when the page re-renders. Kept
  // current in an effect (declared first, so it runs first), not during
  // render, so the React Compiler still compiles this hook.
  const initialRef = useRef(initial)
  useEffect(() => {
    initialRef.current = initial
  }, [initial])
  // Which recording a pending Retry is for, read by the load below. A ref
  // rather than a dependency, and set in an effect for the same reason.
  const pendingRetryRef = useRef<string | null>(null)
  useEffect(() => {
    pendingRetryRef.current = state.fileId === null ? state.retriedFileId : null
  }, [state.fileId, state.retriedFileId])

  const retry = useCallback(() => {
    setState({
      fileId: null,
      data: null,
      error: null,
      retriedFileId: fitnessFileId ?? null
    })
    setAttempt((prev) => ({
      fileId: fitnessFileId ?? null,
      count: prev.count + 1
    }))
  }, [fitnessFileId])

  useEffect(() => {
    if (!fitnessFileId) return
    const seed = initialRef.current
    if (
      attempt.fileId !== fitnessFileId &&
      seed?.fitnessFileId === fitnessFileId
    ) {
      setState((prev) =>
        prev.fileId === fitnessFileId && prev.data === seed.data
          ? prev
          : {
              fileId: fitnessFileId,
              data: seed.data,
              error: null,
              retriedFileId: null
            }
      )
      return
    }
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    // A first load tries once more on its own before it says it failed; a
    // Retry the reader pressed on this recording answers at once.
    const isReaderRetry = pendingRetryRef.current === fitnessFileId
    const retriedFileId = isReaderRetry ? fitnessFileId : null
    // A Retry for another recording that never landed (the reader moved on)
    // is dropped, so coming back to that recording is an ordinary load.
    if (!isReaderRetry && pendingRetryRef.current !== null) {
      setState((prev) =>
        prev.fileId === null && prev.retriedFileId !== null
          ? { ...prev, retriedFileId: null }
          : prev
      )
    }

    const load = async (triesLeft: number) => {
      try {
        const data = await getFitnessRouteData(fitnessFileId)
        if (cancelled) return
        setState({ fileId: fitnessFileId, data, error: null, retriedFileId })
      } catch (error) {
        if (cancelled) return
        if (triesLeft > 0 && isWorthRetrying(error)) {
          retryTimer = setTimeout(
            () => void load(triesLeft - 1),
            ROUTE_DATA_SILENT_RETRY_MS
          )
          return
        }
        setState({
          fileId: fitnessFileId,
          data: null,
          error: ROUTE_DATA_ERROR_MESSAGE,
          retriedFileId
        })
      }
    }

    void load(isReaderRetry ? 0 : 1)
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [fitnessFileId, attempt])

  const isCurrent = Boolean(fitnessFileId) && state.fileId === fitnessFileId
  return {
    data: isCurrent ? state.data : null,
    isLoading: Boolean(fitnessFileId) && !isCurrent,
    error: isCurrent ? state.error : null,
    afterRetry:
      Boolean(fitnessFileId) &&
      state.retriedFileId === fitnessFileId &&
      (isCurrent || state.fileId === null),
    retry
  }
}
