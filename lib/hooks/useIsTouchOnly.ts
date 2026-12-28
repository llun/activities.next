'use client'

import { useSyncExternalStore } from 'react'

const COARSE_QUERY = '(pointer: coarse)'
const FINE_QUERY = '(any-pointer: fine)'

const hasMatchMedia = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'

const subscribe = (onChange: () => void) => {
  if (!hasMatchMedia()) return () => {}
  const lists = [COARSE_QUERY, FINE_QUERY].map((query) =>
    window.matchMedia(query)
  )
  for (const list of lists) list.addEventListener('change', onChange)
  return () => {
    for (const list of lists) list.removeEventListener('change', onChange)
  }
}

const getSnapshot = () =>
  hasMatchMedia() &&
  window.matchMedia(COARSE_QUERY).matches &&
  !window.matchMedia(FINE_QUERY).matches

/**
 * True where touch is the only pointer (a phone, a bare tablet); false for a
 * tablet with a trackpad, on the server and without `matchMedia`.
 */
export const useIsTouchOnly = (): boolean =>
  useSyncExternalStore(subscribe, getSnapshot, () => false)
