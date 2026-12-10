'use client'

import { useCallback, useSyncExternalStore } from 'react'

import type { Status } from '@/lib/types/domain/status'

// A status re-read after its background work finished (a fitness file's map and
// caption), keyed by id, so every feed showing that post can take the new body
// without a reload. The feed's own copy keeps the viewer's interaction state;
// only the body fields are read from here (see `withRefreshedStatusBody`).

const refreshedStatuses = new Map<string, Status>()
const listeners = new Map<string, Set<() => void>>()

const MAX_REFRESHED_STATUSES = 64

const hasListeners = (statusId: string) => {
  const statusListeners = listeners.get(statusId)
  return Boolean(statusListeners && statusListeners.size > 0)
}

export const publishRefreshedStatus = (status: Status) => {
  // Re-publishing an id moves it to newest, so the cap drops the least
  // recently published body rather than one a feed is still showing.
  refreshedStatuses.delete(status.id)
  while (refreshedStatuses.size >= MAX_REFRESHED_STATUSES) {
    // Only an unsubscribed body can go: dropping one a mounted card reads
    // would revert that card to the processing copy and restart its polling.
    const oldestKey = [...refreshedStatuses.keys()].find(
      (key) => !hasListeners(key)
    )
    if (oldestKey === undefined) break
    refreshedStatuses.delete(oldestKey)
  }
  refreshedStatuses.set(status.id, status)
  const statusListeners = listeners.get(status.id)
  if (!statusListeners) return
  for (const listener of [...statusListeners]) listener()
}

export const getRefreshedStatus = (statusId: string): Status | null =>
  refreshedStatuses.get(statusId) ?? null

export const subscribeRefreshedStatus = (
  statusId: string,
  listener: () => void
): (() => void) => {
  let statusListeners = listeners.get(statusId)
  if (!statusListeners) {
    statusListeners = new Set()
    listeners.set(statusId, statusListeners)
  }
  statusListeners.add(listener)

  return () => {
    const current = listeners.get(statusId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(statusId)
  }
}

const getServerSnapshot = () => null

/** The refreshed copy of `statusId`, or null while the feed's own copy stands. */
export const useRefreshedStatus = (statusId: string): Status | null => {
  const subscribe = useCallback(
    (listener: () => void) => subscribeRefreshedStatus(statusId, listener),
    [statusId]
  )
  const getSnapshot = useCallback(
    () => getRefreshedStatus(statusId),
    [statusId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

export const resetRefreshedStatusesForTesting = () => {
  refreshedStatuses.clear()
  listeners.clear()
}
