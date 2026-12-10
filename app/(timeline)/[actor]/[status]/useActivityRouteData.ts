'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  type FitnessRouteDataResponse,
  type InitialRouteData,
  getFitnessRouteData
} from '@/lib/client/fitnessRoutes'

export const ROUTE_DATA_ERROR_MESSAGE =
  'Could not load route and analysis data for this activity.'

/**
 * A failed load is tried once more on its own after this long, before the page
 * says anything: most failures are a dropped connection or a cold server, and
 * a second try usually lands.
 */
export const ROUTE_DATA_SILENT_RETRY_MS = 1_000

export interface ActivityRouteData {
  /** The payload for `fitnessFileId`, or null until it has loaded. */
  data: FitnessRouteDataResponse | null
  isLoading: boolean
  error: string | null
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
  const [state, setState] = useState<{
    fileId: string | null
    data: FitnessRouteDataResponse | null
    error: string | null
  }>(() =>
    initial && initial.fitnessFileId === fitnessFileId
      ? { fileId: initial.fitnessFileId, data: initial.data, error: null }
      : { fileId: null, data: null, error: null }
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

  const retry = useCallback(() => {
    setState({ fileId: null, data: null, error: null })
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
          : { fileId: fitnessFileId, data: seed.data, error: null }
      )
      return
    }
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const load = async (triesLeft: number) => {
      try {
        const data = await getFitnessRouteData(fitnessFileId)
        if (cancelled) return
        setState({ fileId: fitnessFileId, data, error: null })
      } catch {
        if (cancelled) return
        if (triesLeft > 0) {
          retryTimer = setTimeout(
            () => void load(triesLeft - 1),
            ROUTE_DATA_SILENT_RETRY_MS
          )
          return
        }
        setState({
          fileId: fitnessFileId,
          data: null,
          error: ROUTE_DATA_ERROR_MESSAGE
        })
      }
    }

    // A first load tries once more on its own before it says it failed; a
    // Retry the reader asked for answers at once.
    const isReaderRetry = attempt.fileId === fitnessFileId && attempt.count > 0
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
    retry
  }
}
