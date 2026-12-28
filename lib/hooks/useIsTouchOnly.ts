'use client'

import { useSyncExternalStore } from 'react'

const COARSE_QUERY = '(pointer: coarse)'
const FINE_QUERY = '(any-pointer: fine)'
const NARROW_QUERY = '(max-width: 767px)'

const hasMatchMedia = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'

const subscribe = (onChange: () => void) => {
  if (!hasMatchMedia()) return () => {}
  const lists = [COARSE_QUERY, FINE_QUERY, NARROW_QUERY].map((query) =>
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
  // The pen of a stylus phone is a fine pointer, but its keyboard is on screen.
  (!window.matchMedia(FINE_QUERY).matches ||
    window.matchMedia(NARROW_QUERY).matches)

/**
 * True where people type on the screen: touch is the only pointer (a phone, a
 * bare tablet), or the main one on a phone-sized screen (a stylus phone). False
 * for a tablet with a trackpad, on the server and without `matchMedia`.
 */
export const useIsTouchOnly = (): boolean =>
  useSyncExternalStore(subscribe, getSnapshot, () => false)
