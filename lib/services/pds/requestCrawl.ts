import {
  type BlueskyPdsConfig,
  normalizePdsRelayUrl
} from '@/lib/config/blueskyPds'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetch,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import type { PdsEventSource } from './firehose/source'

export const PDS_REQUEST_CRAWL_TIMEOUT_MS = 15_000
export const PDS_REQUEST_CRAWL_INITIAL_RETRY_MS = 30_000
export const PDS_REQUEST_CRAWL_MAX_RETRY_MS = 10 * 60 * 1000
export const PDS_REQUEST_CRAWL_MAX_DURATION_MS = 60 * 60 * 1000
// A relay is told to crawl again at most this often per hostname, like the
// reference PDS's `Crawlers.notifyOfUpdate`.
export const PDS_REQUEST_CRAWL_NOTIFY_INTERVAL_MS = 20 * 60 * 1000

const REQUEST_CRAWL_PATH = '/xrpc/com.atproto.sync.requestCrawl'

export type PdsCrawlRequestResult =
  | {
      relay: string
      ok: true
      statusCode: number
    }
  | {
      relay: string
      ok: false
      statusCode?: number
      error: Error
    }

export type RequestPdsCrawlOptions = {
  hostname: string
  relays: readonly string[]
  signal?: AbortSignal
  timeoutMs?: number
  fetch?: SafeRemoteFetch
}

const requestSingleRelayCrawl = async ({
  hostname,
  relay,
  signal,
  timeoutMs,
  fetch
}: {
  hostname: string
  relay: string
  signal?: AbortSignal
  timeoutMs: number
  fetch: SafeRemoteFetch
}): Promise<PdsCrawlRequestResult> => {
  const normalizedRelay = normalizePdsRelayUrl(relay)
  if (!normalizedRelay) {
    return {
      relay,
      ok: false,
      error: new Error(`Invalid HTTPS relay URL: ${relay}`)
    }
  }

  try {
    const response = await fetch({
      url: `${normalizedRelay}${REQUEST_CRAWL_PATH}`,
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify({ hostname }),
      timeoutInMilliseconds: timeoutMs,
      allowCrossHostRedirects: false,
      reuseConnections: true,
      ...(signal ? { signal } : {})
    })

    if (response.statusCode >= 200 && response.statusCode < 300) {
      return {
        relay: normalizedRelay,
        ok: true,
        statusCode: response.statusCode
      }
    }

    return {
      relay: normalizedRelay,
      ok: false,
      statusCode: response.statusCode,
      error: new Error(
        `Relay ${normalizedRelay} rejected requestCrawl with HTTP ${response.statusCode}`
      )
    }
  } catch (error) {
    return {
      relay: normalizedRelay,
      ok: false,
      error: toLoggableError(error)
    }
  }
}

/**
 * Calls `com.atproto.sync.requestCrawl` on each HTTPS relay in `relays` for
 * `hostname`, routed through `safeRemoteFetch`.
 */
export const requestPdsCrawl = async ({
  hostname,
  relays,
  signal,
  timeoutMs = PDS_REQUEST_CRAWL_TIMEOUT_MS,
  fetch = safeRemoteFetch
}: RequestPdsCrawlOptions): Promise<PdsCrawlRequestResult[]> =>
  Promise.all(
    relays.map((relay) =>
      requestSingleRelayCrawl({
        hostname,
        relay,
        signal,
        timeoutMs,
        fetch
      })
    )
  )

export type StartPdsCrawlRequestsOptions = {
  timeoutMs?: number
  initialRetryMs?: number
  maxRetryMs?: number
  maxDurationMs?: number
  fetch?: SafeRemoteFetch
  // When given, every new event on it asks the relays to crawl again, at most
  // once per `notifyIntervalMs` per (hostname, relay).
  eventSource?: PdsEventSource
  notifyIntervalMs?: number
  // The newest sequenced event, so a wake-up of the event source without a
  // new event (SQLite polls every second; PostgreSQL wakes on reconnect)
  // asks no relay to crawl.
  getNewestSeq?: () => Promise<number | null>
}

/**
 * Asks every configured relay to crawl each enabled PDS domain at start-up,
 * retrying failures per (domain, relay) with exponential backoff until one
 * attempt succeeds or `maxDurationMs` (default 1 hour) elapses. With an
 * `eventSource`, each new event asks the relays again, throttled per
 * (hostname, relay). Returns a stop function that aborts in-flight requests,
 * cancels pending retries and unsubscribes from the event source.
 */
export const startPdsCrawlRequests = (
  config: BlueskyPdsConfig | null,
  {
    timeoutMs = PDS_REQUEST_CRAWL_TIMEOUT_MS,
    initialRetryMs = PDS_REQUEST_CRAWL_INITIAL_RETRY_MS,
    maxRetryMs = PDS_REQUEST_CRAWL_MAX_RETRY_MS,
    maxDurationMs = PDS_REQUEST_CRAWL_MAX_DURATION_MS,
    fetch = safeRemoteFetch,
    eventSource,
    notifyIntervalMs = PDS_REQUEST_CRAWL_NOTIFY_INTERVAL_MS,
    getNewestSeq
  }: StartPdsCrawlRequestsOptions = {}
): (() => void) => {
  if (!config) return () => {}

  const abortController = new AbortController()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const lastNotifiedAt = new Map<string, number>()
  const notifyKey = (hostname: string, relay: string): string =>
    `${hostname}\n${relay}`
  let stopped = false

  const startRelayTask = (
    domain: string,
    hostname: string,
    relay: string
  ): void => {
    const startedAt = Date.now()
    let delayMs = initialRetryMs

    const runAttempt = async (): Promise<void> => {
      if (stopped) return

      const [result] = await requestPdsCrawl({
        hostname,
        relays: [relay],
        signal: abortController.signal,
        timeoutMs,
        fetch
      })

      if (stopped || !result) return

      if (result.ok) {
        logger.info(
          {
            domain,
            hostname,
            relay: result.relay,
            statusCode: result.statusCode
          },
          'Requested Bluesky relay crawl'
        )
        return
      }

      logger.error(
        {
          domain,
          hostname,
          relay: result.relay,
          ...(result.statusCode !== undefined
            ? { statusCode: result.statusCode }
            : {}),
          err: toLoggableError(result.error)
        },
        'Failed to request Bluesky relay crawl'
      )

      const elapsedMs = Date.now() - startedAt
      if (elapsedMs + delayMs > maxDurationMs) {
        return
      }

      const waitMs = delayMs
      delayMs = Math.min(delayMs * 2, maxRetryMs)

      const timer = setTimeout(() => {
        timers.delete(timer)
        void runAttempt()
      }, waitMs)
      timer.unref?.()
      timers.add(timer)
    }

    void runAttempt()
  }

  for (const entry of Object.values(config)) {
    if (!entry.enabled) continue
    for (const relay of entry.relays) {
      // The start-up request is the first notification for this pair.
      lastNotifiedAt.set(notifyKey(entry.hostname, relay), Date.now())
      startRelayTask(entry.domain, entry.hostname, relay)
    }
  }

  // The newest seq a crawl request covers: read once at start-up (the
  // start-up request covers it), then on each wake-up. Undefined until a read
  // succeeds, so after a failed start-up read the next event counts as new.
  let lastSeenSeq: number | null | undefined
  let checking = false
  // A wake-up during a read is checked again after it: PostgreSQL's source
  // is edge-triggered, so a dropped wake-up would not come back.
  let recheck = false
  const readNewestSeq = async (): Promise<number | null | undefined> => {
    try {
      return await getNewestSeq?.()
    } catch (error) {
      logger.warn(
        { err: toLoggableError(error) },
        'Failed to read the newest PDS event for relay crawl requests'
      )
      return undefined
    }
  }
  const finishCheck = (): void => {
    checking = false
    if (recheck && !stopped) {
      recheck = false
      void notifyRelays()
    }
  }
  const hasNewEvent = async (): Promise<boolean> => {
    if (checking) {
      recheck = true
      return false
    }
    checking = true
    try {
      const newest = await readNewestSeq()
      if (newest === undefined || newest === null) return false
      if (
        lastSeenSeq !== undefined &&
        lastSeenSeq !== null &&
        newest <= lastSeenSeq
      ) {
        return false
      }
      lastSeenSeq = newest
      return true
    } finally {
      finishCheck()
    }
  }
  if (getNewestSeq) {
    checking = true
    void readNewestSeq()
      .then((newest) => {
        if (lastSeenSeq === undefined && newest !== undefined) {
          lastSeenSeq = newest
        }
      })
      .finally(finishCheck)
  }

  const notifyRelays = async (): Promise<void> => {
    if (stopped) return
    if (getNewestSeq && (!(await hasNewEvent()) || stopped)) return
    const now = Date.now()
    for (const entry of Object.values(config)) {
      if (!entry.enabled) continue
      const due = entry.relays.filter((relay) => {
        const last = lastNotifiedAt.get(notifyKey(entry.hostname, relay))
        return last === undefined || now - last >= notifyIntervalMs
      })
      if (due.length === 0) continue
      for (const relay of due) {
        lastNotifiedAt.set(notifyKey(entry.hostname, relay), now)
      }
      try {
        const results = await requestPdsCrawl({
          hostname: entry.hostname,
          relays: due,
          signal: abortController.signal,
          timeoutMs,
          fetch
        })
        if (stopped) return
        for (const result of results) {
          if (result.ok) continue
          logger.warn(
            {
              domain: entry.domain,
              hostname: entry.hostname,
              relay: result.relay,
              ...(result.statusCode !== undefined
                ? { statusCode: result.statusCode }
                : {}),
              err: toLoggableError(result.error)
            },
            'Failed to request Bluesky relay crawl after a new event'
          )
        }
      } catch (error) {
        if (stopped) return
        logger.warn(
          {
            domain: entry.domain,
            hostname: entry.hostname,
            err: toLoggableError(error)
          },
          'Failed to request Bluesky relay crawl after a new event'
        )
      }
    }
  }

  const unsubscribe = eventSource?.subscribe(() => {
    void notifyRelays()
  })

  return () => {
    if (stopped) return
    stopped = true
    unsubscribe?.()
    for (const timer of timers) {
      clearTimeout(timer)
    }
    timers.clear()
    abortController.abort()
  }
}
