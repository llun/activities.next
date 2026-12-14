'use client'

import { useSyncExternalStore } from 'react'

// Tailwind's `max-md` (`md` is 48rem), written as `max-width` so Safari before
// 16.4 (no range syntax) matches it too: where the album dialog stacks its
// fields over the picker instead of setting them side by side.
const QUERY = '(max-width: 47.99rem)'

const subscribe = (onChange: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {}
  const list = window.matchMedia(QUERY)
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

const getSnapshot = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(QUERY).matches

/** True below the `md` breakpoint; false on the server and without `matchMedia`. */
export const useIsBelowMd = (): boolean =>
  useSyncExternalStore(subscribe, getSnapshot, () => false)
