'use client'

import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { FC, useEffect, useState } from 'react'

import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'

import {
  POST_ROW_SELECTOR,
  getPageShortcut,
  isKeyboardTaken
} from './pageShortcut'

const ShortcutsDialog = dynamic(
  () => import('./ShortcutsDialog').then((module) => module.ShortcutsDialog),
  { ssr: false }
)

interface Props {
  onNewPost: () => void
}

/**
 * The page's keyboard shortcuts. Only the listener and its guard are in every
 * page's first-load JavaScript; moving between posts and the list of
 * shortcuts load on first use.
 */
export const PageShortcuts: FC<Props> = ({ onNewPost }) => {
  // undefined until the first `?`, so the dialog is not loaded before it.
  const [helpOpen, setHelpOpen] = useState<boolean>()

  const pathname = usePathname()
  // Back and Forward still work under a dialog: it closes with its page.
  useEffect(() => setHelpOpen((open) => open && false), [pathname])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = getPageShortcut(event)
      if (!shortcut) return
      if (shortcut === 'new-post' || shortcut === 'help') {
        event.preventDefault()
        if (shortcut === 'new-post') return onNewPost()
        const { pathname: page } = window.location
        const openHelp = () => {
          // The first press waits for the code, as below.
          if (
            page === window.location.pathname &&
            !isKeyboardTaken(document.activeElement)
          ) {
            setHelpOpen(true)
          }
        }
        // When the code does not load, the boundary below says so.
        import('./ShortcutsDialog').then(openHelp, openHelp)
        return
      }
      if (!document.querySelector(POST_ROW_SELECTOR)) return
      event.preventDefault()
      const { target } = event
      import('./postNavigation').then(
        ({ movePostFocus, openPostRow }) => {
          if (shortcut === 'open') openPostRow(target as HTMLElement)
          // The first press waits for the code: something else may have taken
          // the keyboard meanwhile.
          else if (!isKeyboardTaken(document.activeElement)) {
            movePostFocus(shortcut)
          }
        },
        // Offline, or a deploy renamed the file: the key does nothing.
        () => {}
      )
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onNewPost])

  return helpOpen === undefined ? null : (
    <LazyChunkBoundary className="fixed inset-x-4 bottom-[calc(1.25rem+var(--new-post-fab-clearance,0px))] z-50 md:left-auto md:w-96">
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </LazyChunkBoundary>
  )
}
