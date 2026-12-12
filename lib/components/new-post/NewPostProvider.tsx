'use client'

import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import {
  FC,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { ReplyToast } from '@/lib/components/posts/reply-toast'
import { useOpenStatusPath } from '@/lib/components/posts/useOpenStatusPath'
import { scrollPageToTop } from '@/lib/components/scroll-to-top-button/scrollPageToTop'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { getStatusDetailPathClient } from '@/lib/utils/getStatusDetailPathClient'

import { NewPostContext, type NewPostContextValue } from './NewPostContext'
import { NewPostFloatingButton } from './NewPostFloatingButton'
import { NEW_POST_QUERY_PARAM, isNewPostShortcut } from './newPostShortcut'

// The composer (PostBox, emoji data, uploads, polls) loads on the first New
// post, so it stays out of every page's first-load JavaScript.
const NewPostDialog = dynamic(
  () => import('./NewPostDialog').then((module) => module.NewPostDialog),
  { ssr: false }
)

// Messages has its own message box along the bottom of the chat.
const PATHS_WITHOUT_FLOATING_BUTTON = ['/messages']

interface Props {
  host: string
  profile: ActorProfile
  isMediaUploadEnabled: boolean
  children: ReactNode
}

/**
 * New post from any signed-in page: the sidebar and rail buttons, the phone's
 * floating button, the `n` shortcut and the home-screen shortcut all call
 * `openNewPost`. On Timeline that focuses the top composer; elsewhere it opens
 * the composer dialog, and a created post shows a "Posted" toast.
 */
export const NewPostProvider: FC<Props> = ({
  host,
  profile,
  isMediaUploadEnabled,
  children
}) => {
  const pathname = usePathname()
  const openStatusPath = useOpenStatusPath()
  const [dialogOpen, setDialogOpen] = useState(false)
  // Set on the first open; the dialog (and the composer in it) then stays
  // mounted for the rest of the visit so closing keeps what was written.
  const [dialogLoaded, setDialogLoaded] = useState(false)
  const [postedStatus, setPostedStatus] = useState<Status | null>(null)
  const [inlineComposer, setInlineComposer] = useState<HTMLElement | null>(null)
  const [inlineComposerInView, setInlineComposerInView] = useState(false)
  const [suppressions, setSuppressions] = useState(0)
  const inlineComposerRef = useRef<HTMLElement | null>(null)

  const openNewPost = useCallback(() => {
    const inline = inlineComposerRef.current
    if (inline?.isConnected) {
      const field = inline.querySelector('textarea')
      // The composer is the first thing on Timeline, under the header.
      scrollPageToTop()
      field?.focus({ preventScroll: true })
      return
    }
    setPostedStatus(null)
    setDialogLoaded(true)
    setDialogOpen(true)
  }, [])

  const registerInlineComposer = useCallback((element: HTMLElement) => {
    inlineComposerRef.current = element
    setInlineComposer(element)
    return () => {
      if (inlineComposerRef.current !== element) return
      inlineComposerRef.current = null
      setInlineComposer(null)
    }
  }, [])

  const suppressFloatingButton = useCallback(() => {
    setSuppressions((count) => count + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      setSuppressions((count) => count - 1)
    }
  }, [])

  // The floating button hides while Timeline's own composer is on screen.
  useEffect(() => {
    if (!inlineComposer || typeof IntersectionObserver === 'undefined') {
      setInlineComposerInView(false)
      return
    }
    const observer = new IntersectionObserver(([entry]) => {
      setInlineComposerInView(Boolean(entry?.isIntersecting))
    })
    observer.observe(inlineComposer)
    return () => observer.disconnect()
  }, [inlineComposer])

  // `n` opens New post when nothing else has the keyboard.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isNewPostShortcut(event)) return
      event.preventDefault()
      openNewPost()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [openNewPost])

  // The home-screen shortcut opens `/app?new-post`: act on it once, then drop
  // it from the address so a reload or Back does not open it again.
  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(NEW_POST_QUERY_PARAM)) return
    url.searchParams.delete(NEW_POST_QUERY_PARAM)
    // null state: Next adopts the new address (see "The open tab is in the
    // address" in docs/architecture.md).
    window.history.replaceState(
      null,
      '',
      `${url.pathname}${url.search}${url.hash}`
    )
    openNewPost()
  }, [openNewPost, pathname])

  const onPosted = useCallback((status: Status) => {
    setDialogOpen(false)
    setPostedStatus(status)
  }, [])

  const dismissToast = useCallback(() => setPostedStatus(null), [])

  const value = useMemo<NewPostContextValue>(
    () => ({ openNewPost, registerInlineComposer, suppressFloatingButton }),
    [openNewPost, registerInlineComposer, suppressFloatingButton]
  )

  const showFloatingButton =
    !dialogOpen &&
    suppressions === 0 &&
    !inlineComposerInView &&
    !PATHS_WITHOUT_FLOATING_BUTTON.some(
      (path) => pathname === path || pathname?.startsWith(`${path}/`)
    )

  return (
    <NewPostContext.Provider value={value}>
      {children}
      {showFloatingButton ? (
        <NewPostFloatingButton onClick={openNewPost} />
      ) : null}
      {dialogLoaded ? (
        <LazyChunkBoundary>
          <NewPostDialog
            key={profile.id}
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            host={host}
            profile={profile}
            isMediaUploadEnabled={isMediaUploadEnabled}
            onPosted={onPosted}
          />
        </LazyChunkBoundary>
      ) : null}
      {postedStatus ? (
        <ReplyToast
          status={postedStatus}
          label="Posted"
          actionLabel="View post"
          onDismiss={dismissToast}
          onViewReply={(status) => {
            setPostedStatus(null)
            void (async () => {
              const path = await getStatusDetailPathClient(status)
              if (path) openStatusPath(path)
            })()
          }}
        />
      ) : null}
    </NewPostContext.Provider>
  )
}
