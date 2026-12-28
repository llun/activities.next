'use client'

import { useEffect, useRef } from 'react'

import { reportRequestFailure } from '@/lib/client/connection'

export const CONVERSATION_REFRESH_INTERVAL_MS = 25_000
/** The longest wait after repeated failures. */
export const CONVERSATION_REFRESH_MAX_INTERVAL_MS = 5 * 60_000
export const CONVERSATION_REFRESH_TIMEOUT_MS = 15_000

interface UseOpenConversationRefreshParams {
  /** The conversation on screen; null stops the refresh. */
  conversationId: string | null
  /** Rejects when the request fails. */
  refresh: (conversationId: string, signal: AbortSignal) => Promise<void>
}

const isVisible = () => document.visibilityState === 'visible'

/**
 * Runs `refresh` every 25 seconds while the page is visible, and at once when
 * it becomes visible or a conversation comes on screen. One request at a time;
 * hiding the page or changing the conversation cancels it. Failures are silent
 * and, from the second in a row, double the wait.
 */
export const useOpenConversationRefresh = ({
  conversationId,
  refresh
}: UseOpenConversationRefreshParams) => {
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  useEffect(() => {
    if (!conversationId) return

    let timer: number | undefined
    let request: AbortController | null = null
    let failures = 0

    const schedule = () => {
      window.clearTimeout(timer)
      if (!isVisible()) return
      timer = window.setTimeout(
        () => void run(),
        Math.min(
          CONVERSATION_REFRESH_INTERVAL_MS * 2 ** Math.max(0, failures - 1),
          CONVERSATION_REFRESH_MAX_INTERVAL_MS
        )
      )
    }

    const run = async () => {
      if (request || !isVisible()) return
      window.clearTimeout(timer)
      const current = new AbortController()
      request = current
      const timeout = window.setTimeout(
        () => current.abort(),
        CONVERSATION_REFRESH_TIMEOUT_MS
      )
      try {
        await refreshRef.current(conversationId, current.signal)
        failures = 0
      } catch (error) {
        // A request `cancel` dropped is not a failure.
        if (request === current) {
          failures += 1
          reportRequestFailure(error)
        }
      } finally {
        window.clearTimeout(timeout)
        if (request === current) {
          request = null
          schedule()
        }
      }
    }

    const cancel = () => {
      window.clearTimeout(timer)
      request?.abort()
      request = null
    }

    const handleVisibilityChange = () => {
      if (isVisible()) void run()
      else cancel()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    void run()
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [conversationId])
}
