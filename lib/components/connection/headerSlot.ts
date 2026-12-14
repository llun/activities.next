'use client'

import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

// Two tiny page-wide stores the connection slot reads, kept outside React
// context so the layout's fallback strip and the page's header (siblings far
// apart in the tree) agree without a provider.

const createStore = <T>(initial: T) => {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(next, value)) return
      value = next
      listeners.forEach((listener) => listener())
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

// How many sticky page headers are mounted to carry the status strip. While
// one is, the layout's fallback strip stays hidden: the header shows the
// message instead.
const hosts = createStore(0)

/** Called by `ConnectionStatusHeaderStrip` on mount; returns the unregister. */
export const registerHeaderStripHost = () => {
  hosts.set(hosts.get() + 1)
  return () => hosts.set(hosts.get() - 1)
}

/**
 * Whether a sticky page header carries the status strip. `false` on the
 * server and on the first render. It subscribes in a layout effect, not
 * `useSyncExternalStore`'s passive one: on the offline launch shell the
 * fallback and the header mount in the same commit, and the header registers
 * in its own layout effect, so a passive subscription would see it only after
 * the fallback had painted for a frame.
 */
export const useHasHeaderStripHost = () => {
  const [hasHost, setHasHost] = useState(false)
  useLayoutEffect(() => {
    const sync = () => setHasHost(hosts.get() > 0)
    sync()
    return hosts.subscribe(sync)
  }, [])
  return hasHost
}

// When the home feed's saved posts were last refreshed, published by the home
// timeline while it is mounted, so the slot can say "updated 5m ago" on the
// same line as "Showing posts kept offline" instead of a second line under the header.
const savedFeed = createStore<number | null>(null)

export const setSavedFeedUpdatedAt = savedFeed.set

export const useSavedFeedUpdatedAt = () =>
  useSyncExternalStore(savedFeed.subscribe, savedFeed.get, () => null)
