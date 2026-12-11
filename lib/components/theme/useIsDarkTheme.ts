'use client'

import { useSyncExternalStore } from 'react'

const isDarkNow = () => document.documentElement.classList.contains('dark')

const subscribe = (onChange: () => void) => {
  if (typeof MutationObserver === 'undefined') return () => {}
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class']
  })
  return () => observer.disconnect()
}

/**
 * Whether the page is drawn dark right now: the `.dark` class on `<html>`,
 * which `THEME_INIT_SCRIPT` sets before paint and `applyTheme` keeps in step
 * with the reader's choice and the OS. It follows every change, and needs no
 * `ThemeProvider`, so a map on an embed page can read it too. The server, and
 * the first client render while hydrating, read light: a map draws only on the
 * client, after that.
 */
export const useIsDarkTheme = (): boolean =>
  useSyncExternalStore(subscribe, isDarkNow, () => false)
