'use client'

import {
  FC,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { LazyGetStarted } from '@/app/(timeline)/(home)/LazyGetStarted'
import type { GetStartedProgress } from '@/app/(timeline)/(home)/getStartedProgress'
import { showsOnlyOwnPosts } from '@/app/(timeline)/(home)/showsOnlyOwnPosts'
import { type GetTimelineResult, getTimeline } from '@/lib/client'
import {
  getConnectionSnapshot,
  onConnectionRestored,
  reportRequestFailure
} from '@/lib/client/connection'
import {
  HydratedTimelineSegment,
  ScrollAnchorState,
  appendOlderPageToSegments,
  clearAllOfflineData,
  getOfflineTimeline,
  mergeFreshPageIntoSegments,
  mergeGapPageIntoSegments,
  reconcileSegmentsWithServerBatch,
  saveOfflineScrollAnchor,
  saveOfflineTimeline
} from '@/lib/client/offline'
import { subscribeAnyLinkPreviewResolved } from '@/lib/client/pendingLinkPreviews'
import { reconcileCachedStatuses } from '@/lib/client/statuses'
import { TimelineRequestError } from '@/lib/client/timelines'
import { AnnouncementIconButton } from '@/lib/components/announcements/AnnouncementBanner'
import { useAnnouncements } from '@/lib/components/announcements/useAnnouncements'
import { setSavedFeedUpdatedAt } from '@/lib/components/connection/headerSlot'
import { HeaderNetworkMenu } from '@/lib/components/header-network-menu'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { useNewPost } from '@/lib/components/new-post/NewPostContext'
import { PageHeader } from '@/lib/components/page-header'
import { PostBox } from '@/lib/components/post-box/post-box'
import { PostListSkeleton } from '@/lib/components/posts/PostListSkeleton'
import {
  MOBILE_FEED_SURFACE_CLASS,
  POST_LIST_FRAME_CLASS
} from '@/lib/components/posts/feedLayout'
import { ReplyToast } from '@/lib/components/posts/reply-toast'
import {
  reconcileStatusesMetadata,
  removeOriginalStatus,
  updateMatchingStatus,
  withBookmarkChange
} from '@/lib/components/posts/statusArray'
import { TimelineFeed } from '@/lib/components/posts/timeline-feed'
import { getStatusReplyTargetId } from '@/lib/components/posts/timelineModel'
import { useLoadMoreOnVisible } from '@/lib/components/posts/useLoadMoreOnVisible'
import { useOpenStatusPath } from '@/lib/components/posts/useOpenStatusPath'
import { useIsPostHidden } from '@/lib/components/preferences/usePostModeration'
import { RefreshButton } from '@/lib/components/refresh-button'
import { scrollPageToTop } from '@/lib/components/scroll-to-top-button/scrollPageToTop'
import { Alert } from '@/lib/components/surface/Alert'
import {
  Timeline,
  type TimelineNetwork,
  homeOfflineTimelineKey
} from '@/lib/services/timelines/types'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import {
  TimelineContext,
  TimelineParentPreview
} from '@/lib/types/domain/timeline'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { cn } from '@/lib/utils'
import { getStatusDetailPathClient } from '@/lib/utils/getStatusDetailPathClient'

import {
  NewPostsPill,
  TimelineScrollToTopButton,
  VIEW_TOP_EDGE,
  createUnseenAboveStore
} from './NewPostsPill'
import { TimelineEmpty } from './TimelineEmpty'

export const POLL_PAGE_LIMIT = 20
export const SCROLL_REST_MS = 120
export const SCROLL_REST_MAX_MS = 2000

export type CompatibleTimelineContext =
  | TimelineContext
  | {
      ancestors?: Record<string, TimelineParentPreview>
      ancestorsById?: Record<string, TimelineParentPreview>
    }

export interface MainPageTimelineProps {
  host: string
  profile: ActorProfile
  currentTime: number
  isMediaUploadEnabled: boolean
  /** Photos the top composer opens with (`/?media=`), already validated. */
  initialMedia?: PostBoxAttachment[]
  /** Files a Web Share Target handed over, seeded into the top composer. */
  initialFiles?: File[]
  /** A workout file a Web Share Target handed over. */
  initialFitnessFile?: File
  /** Text or a link a Web Share Target handed over, for the composer text. */
  initialText?: string
  /**
   * Drawn below the page header, right above the top composer: the Web Share
   * Target confirmation and its notices (OfflineAppShell).
   */
  composerNotice?: ReactNode
  statuses: Status[]
  timelineContext?: CompatibleTimelineContext
  initialNextMaxStatusId?: string | null
  postLineLimit?: PostLineLimit
  readingGroupBoosts?: boolean
  initialSegments?: HydratedTimelineSegment[]
  initialScrollAnchor?: ScrollAnchorState | null
  initialLastRefreshedAt?: number | null
  refreshOnMount?: boolean
  onUnauthorized?: () => void
  /**
   * The Home's network choice (`?network=`). Every fetch keeps it, and the
   * filtered feed has its own offline cache so it never overwrites the mixed
   * Home's. Callers key the component on it, so it never changes in place.
   */
  network?: TimelineNetwork
  /**
   * The actor has a linked Bluesky account, so the header offers the network
   * menu. Without one Home is always mixed and has nothing to choose.
   */
  hasNetworkMenu?: boolean
  /**
   * Drawn in place of the default empty panel while the feed has no posts,
   * also after a failed load (the offline shell's unsaved filtered feed).
   */
  emptyState?: ReactNode
  /**
   * A new member's steps, shown above the feed until somebody else's post is
   * in it. Left out once the list is done or hidden.
   */
  getStarted?: GetStartedProgress | null
  /** The actor id of the linked Bluesky account, whose posts are own posts. */
  ownBlueskyActorId?: string
}

// Back shows the page as first fetched, so who hid the list is kept here for as
// long as the tab lives.
const hiddenGetStartedActorIds = new Set<string>()

// Below `md`: the hairline a full-bleed feed starts under.
const MOBILE_DIVIDER_CLASS =
  'max-md:ml-[calc(50%_-_50vw)] max-md:h-px max-md:w-screen max-md:bg-border md:hidden'

// All networks is the default view, so it is not in the address.
const HOME_NETWORK_LINKS = [
  { id: 'all', href: '/' },
  { id: 'activitypub', href: '/?network=activitypub' },
  { id: 'bluesky', href: '/?network=bluesky' }
] as const

const isUnauthorizedError = (error: unknown): boolean => {
  if (
    typeof TimelineRequestError !== 'undefined' &&
    error instanceof TimelineRequestError
  ) {
    return error.isUnauthorized
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    ((error as { status?: number }).status === 401 ||
      (error as { status?: number }).status === 403)
  ) {
    return true
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'isUnauthorized' in error &&
    Boolean((error as { isUnauthorized?: boolean }).isUnauthorized)
  ) {
    return true
  }
  return false
}

const findStatusElement = (statusId: string): HTMLElement | null => {
  if (typeof document === 'undefined') return null
  const elements = document.querySelectorAll<HTMLElement>('[data-status-id]')
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]
    if (el.getAttribute('data-status-id') === statusId) {
      return el
    }
  }
  const rows = document.querySelectorAll<HTMLElement>('[data-row-status-ids]')
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const ids = (row.getAttribute('data-row-status-ids') ?? '').split(' ')
    if (ids.includes(statusId)) {
      return row
    }
  }
  return null
}

/**
 * The status id to remember for a feed row. A combined or thread row carries
 * its oldest post in `data-status-id`, while the feed's first status is the
 * newest one; when the row holds the feed's first status, remember that id so
 * `isTopOfFeedAnchor` still sees the reader at the top. Restoring finds the
 * row by any id it holds (`findStatusElement`).
 */
const getAnchorStatusId = (
  el: HTMLElement,
  firstStatusId: string | undefined
): string | null => {
  if (
    firstStatusId &&
    (el.getAttribute('data-row-status-ids') ?? '')
      .split(' ')
      .includes(firstStatusId)
  ) {
    return firstStatusId
  }
  return el.getAttribute('data-status-id')
}

const isTopOfFeedAnchor = (
  anchor: ScrollAnchorState | null | undefined,
  firstStatusId: string | undefined
): boolean => {
  if (!anchor || !anchor.statusId) return true
  return Boolean(
    firstStatusId &&
    anchor.statusId === firstStatusId &&
    anchor.offsetTop > VIEW_TOP_EDGE
  )
}

export const MainPageTimeline: FC<MainPageTimelineProps> = ({
  host,
  profile,
  currentTime,
  isMediaUploadEnabled,
  initialMedia,
  initialFiles,
  initialFitnessFile,
  initialText,
  composerNotice,
  statuses,
  timelineContext,
  initialNextMaxStatusId = null,
  postLineLimit,
  readingGroupBoosts,
  initialSegments,
  initialScrollAnchor = null,
  initialLastRefreshedAt = null,
  refreshOnMount = false,
  onUnauthorized,
  network,
  hasNetworkMenu = false,
  emptyState,
  getStarted,
  ownBlueskyActorId
}) => {
  const offlineTimeline = homeOfflineTimelineKey(network)
  const openStatusPath = useOpenStatusPath()
  // New post (sidebar, rail, floating button, `n`) focuses this composer
  // instead of opening a second one in a dialog.
  const registerInlineComposer = useNewPost()?.registerInlineComposer
  const inlineComposerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = inlineComposerRef.current
    if (!element || !registerInlineComposer) return
    return registerInlineComposer(element)
  }, [registerInlineComposer])
  // One announcements state for every copy the header renders (desktop box and
  // mobile bar), so there is one fetch, one timer and one open state.
  const announcements = useAnnouncements()

  const [segments, setSegments] = useState<HydratedTimelineSegment[]>(() => {
    if (initialSegments && initialSegments.length > 0) {
      return initialSegments
    }
    if (statuses && statuses.length > 0) {
      return [
        {
          statuses,
          nextMaxStatusId: initialNextMaxStatusId ?? null,
          prevMinStatusId: statuses[0]?.id ?? null
        }
      ]
    }
    return []
  })
  const segmentsRef = useRef<HydratedTimelineSegment[]>(segments)
  segmentsRef.current = segments

  const currentStatuses = useMemo(
    () => segments.flatMap((s) => s.statuses),
    [segments]
  )
  const currentStatusesRef = useRef<Status[]>(currentStatuses)
  currentStatusesRef.current = currentStatuses

  const normalizedTimelineContext = useMemo((): TimelineContext | undefined => {
    if (!timelineContext) return undefined
    if ('ancestorsById' in timelineContext && timelineContext.ancestorsById) {
      return { ancestorsById: timelineContext.ancestorsById }
    }
    if ('ancestors' in timelineContext && timelineContext.ancestors) {
      return { ancestorsById: timelineContext.ancestors }
    }
    return { ancestorsById: {} }
  }, [timelineContext])

  const [currentTimelineContext, setCurrentTimelineContext] = useState<
    TimelineContext | undefined
  >(normalizedTimelineContext)

  const [replyToastStatus, setReplyToastStatus] = useState<Status | null>(null)
  const [hasMoreStatuses, setHasMoreStatuses] = useState<boolean>(() => {
    if (initialSegments && initialSegments.length > 0) {
      return Boolean(
        initialSegments[initialSegments.length - 1]?.nextMaxStatusId
      )
    }
    return statuses.length > 0 || Boolean(initialNextMaxStatusId)
  })
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] =
    useState<boolean>(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [newerPostsCount, setNewerPostsCount] = useState<number>(0)
  const newerPostsCountRef = useRef(newerPostsCount)
  newerPostsCountRef.current = newerPostsCount
  // The new-posts pill leaves out what the feed won't show this viewer.
  const isPostHidden = useIsPostHidden()
  const isPostHiddenRef = useRef(isPostHidden)
  isPostHiddenRef.current = isPostHidden
  const [hasMoreNewerPosts, setHasMoreNewerPosts] = useState<boolean>(false)
  const stagedPageRef = useRef<GetTimelineResult | null>(null)
  const stagedFetchedAtRef = useRef<number | null>(null)
  const applyFreshPageRef = useRef<
    | ((
        result: GetTimelineResult,
        options?: { preserveScroll?: true; automatic?: true; fromHeld?: true },
        resetRevisionAtStart?: number
      ) => Promise<void>)
    | null
  >(null)
  const [stagedCount, setStagedCount] = useState(0)
  const [stagedHasGap, setStagedHasGap] = useState(false)
  // Posts loaded above the reading spot that the reader has not scrolled to
  // yet. They count towards the "new posts" pill with the polled posts that
  // are not loaded at all.
  const [unseenAbove] = useState(createUnseenAboveStore)
  const [isRefreshing, setIsRefreshing] = useState<boolean>(() =>
    Boolean(
      refreshOnMount &&
      statuses.length === 0 &&
      (!initialSegments || initialSegments.length === 0)
    )
  )
  const [loadingGapSegmentIndex, setLoadingGapSegmentIndex] = useState<
    number | null
  >(null)

  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(
    initialLastRefreshedAt
  )
  const [pendingScrollAnchor, setPendingScrollAnchor] =
    useState<ScrollAnchorState | null>(() => {
      const initialFirstStatusId = (
        initialSegments && initialSegments.length > 0
          ? initialSegments[0]?.statuses
          : statuses
      )?.[0]?.id
      return isTopOfFeedAnchor(initialScrollAnchor, initialFirstStatusId)
        ? null
        : initialScrollAnchor
    })
  const currentScrollAnchorRef = useRef<ScrollAnchorState | null>(
    pendingScrollAnchor
  )
  const [isScrolledDown, setIsScrolledDown] = useState<boolean>(() =>
    Boolean(pendingScrollAnchor)
  )
  const [hydratedActorId, setHydratedActorId] = useState<string | null>(() =>
    initialSegments && initialSegments.length > 0 ? profile.id : null
  )
  // The status strip says how old the saved posts are on its own line
  // ("Showing posts kept offline · updated 5m ago"), so publish it there.
  useEffect(() => {
    setSavedFeedUpdatedAt(lastRefreshedAt)
    return () => setSavedFeedUpdatedAt(null)
  }, [lastRefreshedAt])

  const isLoadingRef = useRef<boolean>(false)
  const isPollingRef = useRef<boolean>(false)
  const lastFailedFetchRef = useRef<(() => Promise<void>) | null>(null)
  const lastStatusIdRef = useRef<string | null>(
    initialNextMaxStatusId ||
      (statuses.length > 0 ? statuses[statuses.length - 1].id : null)
  )
  const activeProfileIdRef = useRef<string>(profile.id)
  activeProfileIdRef.current = profile.id
  const stagedActorIdRef = useRef<string>(profile.id)
  const segmentsActorIdRef = useRef<string>(profile.id)
  const hydratedOnceForActorRef = useRef<string | null>(
    initialSegments && initialSegments.length > 0 ? profile.id : null
  )
  const lastReconciledAtRef = useRef<number>(0)
  const refreshTimelineRef = useRef<
    | ((options?: {
        preserveScroll?: true
        automatic?: true
        actorRetry?: true
      }) => Promise<void>)
    | null
  >(null)
  const restoredAnchorRef = useRef<string | null>(null)
  const scrollAnchorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  )
  const scrollingToTopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  )
  const isScrollingToTopRef = useRef<boolean>(false)
  const lastJumpScrollYRef = useRef<number>(0)
  const scrollResetRevisionRef = useRef<number>(0)
  const lastScrollAtRef = useRef<number>(0)

  const waitForScrollRest = useCallback(async () => {
    if (
      lastScrollAtRef.current === 0 ||
      Date.now() - lastScrollAtRef.current >= SCROLL_REST_MS
    ) {
      return
    }
    const startedAt = Date.now()
    while (Date.now() - lastScrollAtRef.current < SCROLL_REST_MS) {
      const elapsed = Date.now() - startedAt
      if (elapsed >= SCROLL_REST_MAX_MS) return
      const restRemaining =
        SCROLL_REST_MS - (Date.now() - lastScrollAtRef.current)
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(restRemaining, SCROLL_REST_MS, SCROLL_REST_MAX_MS - elapsed)
        )
      )
    }
  }, [])

  const clearScrollingToTop = useCallback(() => {
    isScrollingToTopRef.current = false
    if (scrollingToTopTimeoutRef.current) {
      clearTimeout(scrollingToTopTimeoutRef.current)
      scrollingToTopTimeoutRef.current = null
    }
  }, [])

  const gapAfterStatusIds = useMemo(() => {
    const map: Record<string, number> = {}
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]
      if (seg.statuses.length > 0 && seg.nextMaxStatusId !== null) {
        const lastStatus = seg.statuses[seg.statuses.length - 1]
        map[lastStatus.id] = i
      }
    }
    return map
  }, [segments])

  useEffect(() => {
    if (segments.length > 0) {
      const last = segments[segments.length - 1]
      setHasMoreStatuses(Boolean(last.nextMaxStatusId))
      if (last.nextMaxStatusId) {
        lastStatusIdRef.current = last.nextMaxStatusId
      }
    }
  }, [segments])

  // Gently reconcile attachment metadata if the statuses prop delivers
  // updated classifications (e.g. after navigating back from detail view,
  // revalidation, or prop update), preserving loaded pages, order, scroll,
  // user interactions, and local state.
  useEffect(() => {
    if (!statuses || statuses.length === 0) return

    setSegments((prev) =>
      prev.map((seg) => ({
        ...seg,
        statuses: reconcileStatusesMetadata(seg.statuses, statuses)
      }))
    )
  }, [statuses])

  useEffect(() => {
    if (normalizedTimelineContext) {
      setCurrentTimelineContext(normalizedTimelineContext)
    }
  }, [normalizedTimelineContext])

  // Set scroll restoration to manual so we control exact anchor preservation
  useEffect(() => {
    if (typeof window !== 'undefined' && window.history) {
      try {
        window.history.scrollRestoration = 'manual'
      } catch {
        // safe ignore
      }
    }
  }, [])

  // Adds every status in `nextSegments` that `previousStatuses` did not have.
  // Whether each one is above the reader is settled by the recount below,
  // once the merged list has rendered and the scroll anchor is restored.
  const markNewAsUnseen = useCallback(
    (previousStatuses: Status[], nextSegments: HydratedTimelineSegment[]) => {
      const previousIds = new Set(previousStatuses.map((status) => status.id))
      unseenAbove.add(
        nextSegments.flatMap((segment) =>
          segment.statuses
            .map((status) => status.id)
            .filter((id) => !previousIds.has(id))
        )
      )
    },
    [unseenAbove]
  )

  // IndexedDB Hydration on mount for profile.id
  useEffect(() => {
    if (initialSegments && initialSegments.length > 0) {
      hydratedOnceForActorRef.current = profile.id
      setHydratedActorId(profile.id)
      return
    }
    if (hydratedOnceForActorRef.current === profile.id) {
      return
    }
    let isCancelled = false
    const hydrateFromOffline = async () => {
      try {
        const cached = await getOfflineTimeline({
          actorId: profile.id,
          timeline: offlineTimeline
        })
        if (isCancelled || activeProfileIdRef.current !== profile.id) return

        if (cached && cached.segments && cached.segments.length > 0) {
          const cachedCount = cached.statuses.length
          const merged =
            statuses.length > 0
              ? mergeFreshPageIntoSegments({
                  currentSegments: cached.segments,
                  incomingStatuses: statuses,
                  incomingNextMaxStatusId: initialNextMaxStatusId ?? null,
                  incomingPrevMinStatusId: statuses[0]?.id ?? null
                })
              : null
          const nextSegments = merged ? merged.segments : cached.segments
          const cachedFirstId =
            cached.statuses[0]?.id ?? cached.segments[0]?.statuses[0]?.id
          const firstId = nextSegments[0]?.statuses[0]?.id
          const validAnchor =
            isTopOfFeedAnchor(cached.scrollAnchor, cachedFirstId) ||
            isTopOfFeedAnchor(cached.scrollAnchor, firstId)
              ? null
              : (cached.scrollAnchor ?? null)

          if (
            cachedCount > statuses.length ||
            (cached.segments.length > 1 && cachedCount > 0) ||
            (cachedCount > 0 && validAnchor !== null)
          ) {
            if (statuses.length > 0 && validAnchor !== null) {
              // The saved reading spot comes back below the fresher first
              // page, so those posts are new to the reader.
              markNewAsUnseen(cached.statuses, nextSegments)
            }
            segmentsActorIdRef.current = profile.id
            setSegments(nextSegments)
            if (cached.ancestorsById) {
              setCurrentTimelineContext((prev) => ({
                ancestorsById: {
                  ...(cached.ancestorsById || {}),
                  ...(prev?.ancestorsById || {})
                }
              }))
            }
            if (cached.lastRefreshedAt) {
              setLastRefreshedAt(cached.lastRefreshedAt)
            }
            if (validAnchor) {
              restoredAnchorRef.current = null
              currentScrollAnchorRef.current = validAnchor
              setPendingScrollAnchor(validAnchor)
              setIsScrolledDown(true)
            }
          }
        }
      } catch {
        // offline read errors are silently ignored
      } finally {
        if (!isCancelled && activeProfileIdRef.current === profile.id) {
          hydratedOnceForActorRef.current = profile.id
          setHydratedActorId(profile.id)
        }
      }
    }
    void hydrateFromOffline()
    return () => {
      isCancelled = true
    }
  }, [
    profile.id,
    initialSegments,
    statuses,
    initialNextMaxStatusId,
    markNewAsUnseen
  ])

  // Offline persistence whenever segments or context change
  useEffect(() => {
    if (segments.length === 0) return
    if (segmentsActorIdRef.current !== profile.id) return
    if (hydratedActorId !== profile.id) return
    const actorId = profile.id
    void saveOfflineTimeline({
      actorId,
      timeline: offlineTimeline,
      segments,
      ancestorsById: currentTimelineContext?.ancestorsById ?? {},
      lastRefreshedAt: lastRefreshedAt ?? Date.now(),
      scrollAnchor: currentScrollAnchorRef.current
    })
  }, [
    profile.id,
    hydratedActorId,
    segments,
    currentTimelineContext,
    lastRefreshedAt
  ])

  useEffect(() => {
    return subscribeAnyLinkPreviewResolved((statusId, resolved) => {
      setSegments((currentSegments) => {
        let hasSegmentChanges = false
        const nextSegments = currentSegments.map((seg) => {
          const updatedStatuses = updateMatchingStatus(
            seg.statuses,
            statusId,
            (target) =>
              !target.linkPreview &&
              target.text === resolved.text &&
              resolved.updatedAt >= target.updatedAt
                ? { ...target, linkPreview: resolved.linkPreview }
                : target
          )
          if (updatedStatuses === seg.statuses) return seg
          hasSegmentChanges = true
          return { ...seg, statuses: updatedStatuses }
        })
        return hasSegmentChanges ? nextSegments : currentSegments
      })
    })
  }, [])

  useEffect(() => {
    if (stagedActorIdRef.current === profile.id) return
    stagedActorIdRef.current = profile.id
    stagedPageRef.current = null
    stagedFetchedAtRef.current = null
    setStagedCount(0)
    setStagedHasGap(false)
    setNewerPostsCount(0)
    setHasMoreNewerPosts(false)
  }, [profile.id])

  // Scroll anchor restoration
  useLayoutEffect(() => {
    if (!pendingScrollAnchor || !pendingScrollAnchor.statusId) return
    if (restoredAnchorRef.current === pendingScrollAnchor.statusId) return

    const el = findStatusElement(pendingScrollAnchor.statusId)
    if (el) {
      const rect = el.getBoundingClientRect()
      const diff = rect.top - pendingScrollAnchor.offsetTop
      if (Math.abs(diff) > 2) {
        window.scrollBy({ top: diff, behavior: 'instant' as ScrollBehavior })
      }
      restoredAnchorRef.current = pendingScrollAnchor.statusId
      setIsScrolledDown(true)
      unseenAbove.recount()
    }
  }, [pendingScrollAnchor, segments, unseenAbove])

  // Scroll anchor tracking
  useEffect(() => {
    if (typeof window === 'undefined') return

    const recordScrollAnchor = () => {
      if (isScrollingToTopRef.current) {
        if (
          window.scrollY <= VIEW_TOP_EDGE ||
          window.scrollY > lastJumpScrollYRef.current
        ) {
          clearScrollingToTop()
        } else {
          lastJumpScrollYRef.current = window.scrollY
          return
        }
      }
      const actorId = activeProfileIdRef.current
      const elements =
        document.querySelectorAll<HTMLElement>('[data-status-id]')
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i]
        const rect = el.getBoundingClientRect()
        if (rect.bottom > VIEW_TOP_EDGE) {
          if (i === 0 && rect.top > VIEW_TOP_EDGE) {
            currentScrollAnchorRef.current = null
            void saveOfflineScrollAnchor({
              actorId,
              timeline: offlineTimeline,
              scrollAnchor: null
            })
            break
          }
          const statusId = getAnchorStatusId(
            el,
            currentStatusesRef.current[0]?.id
          )
          if (statusId) {
            const anchor: ScrollAnchorState = {
              statusId,
              offsetTop: Math.round(rect.top),
              updatedAt: Date.now()
            }
            currentScrollAnchorRef.current = anchor
            void saveOfflineScrollAnchor({
              actorId,
              timeline: offlineTimeline,
              scrollAnchor: anchor
            })
          }
          break
        }
      }
    }

    const cancelSmoothScrollToTop = () => {
      clearScrollingToTop()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
        clearScrollingToTop()
      }
    }

    const handleScroll = () => {
      lastScrollAtRef.current = Date.now()
      if (isScrollingToTopRef.current) {
        if (
          window.scrollY <= VIEW_TOP_EDGE ||
          window.scrollY > lastJumpScrollYRef.current
        ) {
          clearScrollingToTop()
        } else {
          lastJumpScrollYRef.current = window.scrollY
          return
        }
      }
      if (scrollAnchorTimeoutRef.current) return
      scrollAnchorTimeoutRef.current = setTimeout(() => {
        scrollAnchorTimeoutRef.current = null
        recordScrollAnchor()
      }, 200)
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        recordScrollAnchor()
      }
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('wheel', cancelSmoothScrollToTop, { passive: true })
    window.addEventListener('touchmove', cancelSmoothScrollToTop, {
      passive: true
    })
    window.addEventListener('pointerdown', cancelSmoothScrollToTop, {
      passive: true
    })
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      if (scrollAnchorTimeoutRef.current) {
        clearTimeout(scrollAnchorTimeoutRef.current)
        scrollAnchorTimeoutRef.current = null
      }
      clearScrollingToTop()
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('wheel', cancelSmoothScrollToTop)
      window.removeEventListener('touchmove', cancelSmoothScrollToTop)
      window.removeEventListener('pointerdown', cancelSmoothScrollToTop)
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [clearScrollingToTop])

  // Recount whenever the list changes (once any pending anchor restore above
  // has put the reading spot back) and as the reader scrolls, so the pill
  // counts down while they read upwards.
  useEffect(() => {
    if (
      pendingScrollAnchor?.statusId &&
      restoredAnchorRef.current !== pendingScrollAnchor.statusId
    ) {
      return
    }
    unseenAbove.recount()
  }, [currentStatuses, pendingScrollAnchor, unseenAbove])

  useEffect(() => {
    if (typeof window === 'undefined') return
    let frame: number | null = null
    const handleScroll = () => {
      lastScrollAtRef.current = Date.now()
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        unseenAbove.recount()
        if (isScrollingToTopRef.current) {
          if (
            window.scrollY <= VIEW_TOP_EDGE ||
            window.scrollY > lastJumpScrollYRef.current
          ) {
            clearScrollingToTop()
          } else {
            setIsScrolledDown(false)
            return
          }
        }
        const first =
          typeof document !== 'undefined'
            ? document.querySelector<HTMLElement>('[data-status-id]')
            : null
        const firstRect = first ? first.getBoundingClientRect() : null
        const scrolledPastTop =
          window.scrollY > VIEW_TOP_EDGE ||
          Boolean(
            firstRect &&
            firstRect.bottom > firstRect.top &&
            firstRect.bottom <= VIEW_TOP_EDGE
          )
        setIsScrolledDown(scrolledPastTop)
      })
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [clearScrollingToTop, unseenAbove])

  // A new post composed in the top box, or a quote created inline from a
  // feed row, is prepended so it appears immediately.
  const onStatusCreated = useCallback(
    (status: Status) => {
      // A post written here is an ActivityPub post (posting to Bluesky is not
      // supported yet), so the Bluesky-only feed neither shows it nor releases
      // its held "new posts" page for it.
      if (network === 'bluesky') return
      const page = stagedPageRef.current
      if (page) {
        stagedPageRef.current = null
        setStagedCount(0)
        setStagedHasGap(false)
        void applyFreshPageRef.current?.(
          page,
          { fromHeld: true },
          scrollResetRevisionRef.current
        )
      }
      setSegments((prev) => {
        if (prev.length === 0) {
          return [
            {
              statuses: [status],
              nextMaxStatusId: null,
              prevMinStatusId: status.id
            }
          ]
        }
        return [
          {
            ...prev[0],
            statuses: [status, ...prev[0].statuses],
            prevMinStatusId: status.id
          },
          ...prev.slice(1)
        ]
      })
    },
    [network]
  )

  // When a reply is created inline from a feed row, update the parent status's
  // reply count and insert the reply directly next to the replied message in the feed.
  const onReplyCreated = useCallback((reply: Status) => {
    const originalReply = getOriginalStatus(reply)
    const parentId =
      ('reply' in originalReply &&
      typeof originalReply.reply === 'string' &&
      originalReply.reply.trim()
        ? originalReply.reply.trim()
        : null) || getStatusReplyTargetId(originalReply)

    setSegments((prev) => {
      let inserted = false
      const updated = prev.map((seg) => {
        if (inserted) return seg

        const withUpdatedCount = updateMatchingStatus(
          seg.statuses,
          parentId || '',
          (target) => ({
            ...target,
            totalReplies: (target.totalReplies ?? 0) + 1,
            replies: target.replies ? [...target.replies, reply] : [reply]
          })
        )

        const parentIndex = withUpdatedCount.findIndex((s) => {
          if (s.id === parentId || s.publicId === parentId) return true
          const orig = getOriginalStatus(s)
          return (
            orig.id === parentId ||
            orig.url === parentId ||
            orig.publicId === parentId
          )
        })

        if (parentIndex !== -1) {
          inserted = true
          if (withUpdatedCount.some((s) => s.id === reply.id)) {
            return { ...seg, statuses: withUpdatedCount }
          }
          const next = [...withUpdatedCount]
          next.splice(parentIndex + 1, 0, reply)
          return { ...seg, statuses: next }
        }

        return { ...seg, statuses: withUpdatedCount }
      })

      if (!inserted) {
        if (updated.length === 0) {
          return [
            {
              statuses: [reply],
              nextMaxStatusId: null,
              prevMinStatusId: reply.id
            }
          ]
        }
        return [
          {
            ...updated[0],
            statuses: [reply, ...updated[0].statuses]
          },
          ...updated.slice(1)
        ]
      }
      return updated
    })

    setReplyToastStatus(reply)
  }, [])

  const onPostUpdated = useCallback((status: Status) => {
    // Announce-aware (like onPostDeleted): also refreshes a boost row whose
    // original was the edited post. An edited status is always a note/poll.
    setSegments((prev) =>
      prev.map((seg) => ({
        ...seg,
        statuses: updateMatchingStatus(
          seg.statuses,
          status.id,
          () => status as StatusNote | StatusPoll
        )
      }))
    )
  }, [])

  const onPostDeleted = useCallback(
    (status: Status) => {
      const stagedPage = stagedPageRef.current
      if (stagedPage) {
        const retained = removeOriginalStatus(stagedPage.statuses, status.id)
        if (retained.length !== stagedPage.statuses.length) {
          const removedCount =
            stagedPage.statuses.slice(0, stagedCount).length -
            removeOriginalStatus(
              stagedPage.statuses.slice(0, stagedCount),
              status.id
            ).length
          stagedPageRef.current = { ...stagedPage, statuses: retained }
          setStagedCount((count) => Math.max(0, count - removedCount))
        }
      }
      setSegments((prev) =>
        prev.map((seg) => ({
          ...seg,
          statuses: removeOriginalStatus(seg.statuses, status.id)
        }))
      )
    },
    [stagedCount]
  )

  const onLikeChanged = useCallback(
    (status: StatusNote | StatusPoll, isLiked: boolean) => {
      setSegments((prev) =>
        prev.map((seg) => ({
          ...seg,
          statuses: updateMatchingStatus(seg.statuses, status.id, (target) => ({
            ...target,
            isActorLiked: isLiked,
            totalLikes: isLiked
              ? target.totalLikes + 1
              : Math.max(0, target.totalLikes - 1)
          }))
        }))
      )
    },
    []
  )

  const onBookmarkChanged = useCallback(
    (
      status: StatusNote | StatusPoll,
      isBookmarked: boolean,
      folderId?: string | null
    ) => {
      setSegments((prev) =>
        prev.map((seg) => ({
          ...seg,
          statuses: updateMatchingStatus(seg.statuses, status.id, (target) =>
            withBookmarkChange(target, isBookmarked, folderId)
          )
        }))
      )
    },
    []
  )

  const onReactionsChanged = useCallback(
    (status: StatusNote | StatusPoll, reactions: StatusReaction[]) => {
      setSegments((prev) =>
        prev.map((seg) => ({
          ...seg,
          statuses: updateMatchingStatus(seg.statuses, status.id, (target) => ({
            ...target,
            reactions
          }))
        }))
      )
    },
    []
  )

  const loadMoreStatuses = useCallback(async () => {
    const currentSegs = segmentsRef.current
    const lastSeg = currentSegs[currentSegs.length - 1]
    const lastStatusId =
      lastSeg?.nextMaxStatusId ??
      lastStatusIdRef.current ??
      (currentStatusesRef.current.length > 0
        ? currentStatusesRef.current[currentStatusesRef.current.length - 1].id
        : null)

    if (isLoadingRef.current || !lastStatusId) return

    isLoadingRef.current = true
    setLoadingMoreStatuses(true)
    setFetchError(null)
    try {
      const result = await getTimeline({
        timeline: Timeline.MAIN,
        network,
        maxStatusId: lastStatusId
      })
      const nextCursor = result.nextMaxStatusId ?? null
      lastStatusIdRef.current = nextCursor
      setHasMoreStatuses(Boolean(result.nextMaxStatusId))
      // Loading older posts means the reader is past any saved reading spot.
      restoredAnchorRef.current = null
      currentScrollAnchorRef.current = null
      setPendingScrollAnchor(null)

      setSegments((prev) => {
        const appended = appendOlderPageToSegments({
          currentSegments: prev,
          incomingStatuses: result.statuses,
          incomingNextMaxStatusId: result.nextMaxStatusId
        })
        return appended.segments
      })

      if (result.context?.ancestorsById) {
        setCurrentTimelineContext((prev) => ({
          ancestorsById: {
            ...(prev?.ancestorsById ?? {}),
            ...result.context?.ancestorsById
          }
        }))
      }
      lastFailedFetchRef.current = null
    } catch (error) {
      if (isUnauthorizedError(error)) {
        try {
          await clearAllOfflineData()
        } catch {
          // safe ignore
        }
        onUnauthorized?.()
        setFetchError('Session expired. Please sign in again.')
      } else {
        reportRequestFailure(error)
        setFetchError('Failed to load posts')
        lastFailedFetchRef.current = loadMoreStatuses
      }
    } finally {
      isLoadingRef.current = false
      setLoadingMoreStatuses(false)
    }
  }, [onUnauthorized])

  const { loadMoreRef, isLoadMoreVisible } = useLoadMoreOnVisible({
    enabled: hasMoreStatuses,
    onLoadMore: loadMoreStatuses
  })

  const applyFreshPage = useCallback(
    async (
      result: GetTimelineResult,
      options?: {
        preserveScroll?: true
        automatic?: true
        fromHeld?: true
      },
      resetRevisionAtStart?: number,
      fetchedAt?: number
    ) => {
      const isCurrentlyScrolledDown = () => {
        if (typeof window !== 'undefined' && window.scrollY > VIEW_TOP_EDGE) {
          return true
        }
        if (typeof document !== 'undefined') {
          const first = document.querySelector<HTMLElement>('[data-status-id]')
          if (first) {
            const firstRect = first.getBoundingClientRect()
            if (
              firstRect.bottom > firstRect.top &&
              firstRect.bottom <= VIEW_TOP_EDGE
            ) {
              return true
            }
          }
        }
        return false
      }
      const previousFirstId = currentStatusesRef.current[0]?.id

      const resetWasTriggered =
        scrollResetRevisionRef.current !== resetRevisionAtStart
      const shouldPreserve = isScrollingToTopRef.current
        ? false
        : options?.preserveScroll || isCurrentlyScrolledDown()
      const effectivePreserve = shouldPreserve && !resetWasTriggered

      let capturedAnchor: { statusId: string; offsetTop: number } | null = null
      if (effectivePreserve && typeof document !== 'undefined') {
        const elements =
          document.querySelectorAll<HTMLElement>('[data-status-id]')
        for (let i = 0; i < elements.length; i++) {
          const el = elements[i]
          const rect = el.getBoundingClientRect()
          if (rect.bottom > VIEW_TOP_EDGE) {
            const statusId = getAnchorStatusId(el, previousFirstId)
            if (statusId) {
              capturedAnchor = {
                statusId,
                offsetTop: Math.round(rect.top)
              }
            }
            break
          }
        }
      }

      const currentIds = new Map(
        currentStatusesRef.current.map((status) => [status.id, status])
      )
      const incomingStatuses = options?.fromHeld
        ? result.statuses.map((status) => currentIds.get(status.id) ?? status)
        : result.statuses
      const heldPageToMerge =
        !options?.automatic && !options?.fromHeld ? stagedPageRef.current : null
      const heldBase = heldPageToMerge
        ? mergeFreshPageIntoSegments({
            currentSegments: segmentsRef.current,
            incomingStatuses: heldPageToMerge.statuses.map(
              (status) => currentIds.get(status.id) ?? status
            ),
            incomingNextMaxStatusId: heldPageToMerge.nextMaxStatusId,
            incomingPrevMinStatusId: heldPageToMerge.prevMinStatusId
          }).segments
        : segmentsRef.current
      const baseSegments = options?.fromHeld ? segmentsRef.current : heldBase
      const merged = mergeFreshPageIntoSegments({
        currentSegments: baseSegments,
        incomingStatuses,
        incomingNextMaxStatusId: result.nextMaxStatusId,
        incomingPrevMinStatusId: result.prevMinStatusId
      })
      const now = Date.now()
      const firstMergedId = merged.segments[0]?.statuses[0]?.id
      const hasNewerPrepended =
        Boolean(firstMergedId) && firstMergedId !== previousFirstId
      const isCapturedTopOfFeed =
        capturedAnchor !== null &&
        (isTopOfFeedAnchor(
          {
            statusId: capturedAnchor.statusId,
            offsetTop: capturedAnchor.offsetTop,
            updatedAt: now
          },
          previousFirstId
        ) ||
          isTopOfFeedAnchor(
            {
              statusId: capturedAnchor.statusId,
              offsetTop: capturedAnchor.offsetTop,
              updatedAt: now
            },
            firstMergedId
          ))
      const willPreserveAnchor =
        effectivePreserve && capturedAnchor !== null && !isCapturedTopOfFeed

      if (
        options?.automatic &&
        !resetWasTriggered &&
        !willPreserveAnchor &&
        hasNewerPrepended &&
        merged.addedNewerCount > 0 &&
        segmentsActorIdRef.current === profile.id &&
        currentStatusesRef.current.length > 0
      ) {
        stagedPageRef.current = result
        stagedFetchedAtRef.current = fetchedAt ?? now
        setStagedCount(merged.addedNewerCount)
        setStagedHasGap(merged.hasGap)
        setNewerPostsCount(0)
        setHasMoreNewerPosts(false)
        lastFailedFetchRef.current = null
        return
      }

      // A refresh that keeps the reading spot loads the newer posts above
      // the reader. One that goes to the top (the pill, a fresh load)
      // shows them on screen.
      if (willPreserveAnchor) {
        markNewAsUnseen(currentStatusesRef.current, merged.segments)
      }
      stagedPageRef.current = null
      const refreshedAt = options?.fromHeld
        ? (stagedFetchedAtRef.current ?? now)
        : now
      stagedFetchedAtRef.current = null
      setStagedCount(0)
      setStagedHasGap(false)
      segmentsActorIdRef.current = profile.id
      setSegments(merged.segments)

      const lastSeg = merged.segments[merged.segments.length - 1]
      if (lastSeg) {
        setHasMoreStatuses(Boolean(lastSeg.nextMaxStatusId))
        lastStatusIdRef.current =
          lastSeg.nextMaxStatusId ||
          (lastSeg.statuses.length > 0
            ? lastSeg.statuses[lastSeg.statuses.length - 1].id
            : null)
      } else {
        setHasMoreStatuses(Boolean(result.nextMaxStatusId))
        lastStatusIdRef.current =
          result.nextMaxStatusId ||
          (result.statuses.length > 0
            ? result.statuses[result.statuses.length - 1].id
            : null)
      }

      const mergedAncestorsById = {
        ...(heldPageToMerge?.context?.ancestorsById ?? {}),
        ...(result.context?.ancestorsById ?? {})
      }
      if (Object.keys(mergedAncestorsById).length > 0) {
        setCurrentTimelineContext((prev) => ({
          ancestorsById: {
            ...(prev?.ancestorsById ?? {}),
            ...mergedAncestorsById
          }
        }))
      }

      setLastRefreshedAt(refreshedAt)
      if (!options?.fromHeld) {
        setNewerPostsCount(0)
        setHasMoreNewerPosts(false)
      }
      lastFailedFetchRef.current = null

      if (willPreserveAnchor && capturedAnchor) {
        restoredAnchorRef.current = null
        const nextAnchor: ScrollAnchorState = {
          statusId: capturedAnchor.statusId,
          offsetTop: hasNewerPrepended
            ? Math.min(capturedAnchor.offsetTop, VIEW_TOP_EDGE)
            : capturedAnchor.offsetTop,
          updatedAt: now
        }
        currentScrollAnchorRef.current = nextAnchor
        setPendingScrollAnchor(nextAnchor)
      } else if (!effectivePreserve || isCapturedTopOfFeed) {
        restoredAnchorRef.current = null
        currentScrollAnchorRef.current = null
        setPendingScrollAnchor(null)
        if (
          !effectivePreserve ||
          typeof window === 'undefined' ||
          window.scrollY <= VIEW_TOP_EDGE
        ) {
          setIsScrolledDown(false)
        }
      }

      // Trigger background batch revalidation of up to 80 cached status.ids outside
      // the newly fetched top page (throttled to at most once every 5 minutes per mount)
      if (now - lastReconciledAtRef.current > 5 * 60 * 1000) {
        lastReconciledAtRef.current = now
        const fetchedIds = new Set(result.statuses.map((s) => s.id))
        const cachedIdsOutsideTop: string[] = []
        for (const seg of merged.segments) {
          for (const st of seg.statuses) {
            if (!fetchedIds.has(st.id)) {
              cachedIdsOutsideTop.push(st.id)
            }
          }
        }

        if (cachedIdsOutsideTop.length > 0) {
          const batchToReconcile = cachedIdsOutsideTop.slice(0, 80)
          void (async () => {
            try {
              const reconcileResult = await reconcileCachedStatuses({
                statusIds: batchToReconcile
              })
              if (
                reconcileResult.removedStatusIds.length > 0 ||
                reconcileResult.statuses.length > 0
              ) {
                setSegments((currSegments) => {
                  const reconciled = reconcileSegmentsWithServerBatch({
                    currentSegments: currSegments,
                    updatedStatuses: reconcileResult.statuses,
                    removedStatusIds: reconcileResult.removedStatusIds
                  })
                  return reconciled.segments
                })
              }
            } catch {
              // background reconciliation is best-effort
            }
          })()
        }
      }
    },
    [markNewAsUnseen, onUnauthorized, profile.id]
  )
  applyFreshPageRef.current = applyFreshPage

  const refreshTimeline = useCallback(
    async (options?: {
      preserveScroll?: true
      automatic?: true
      actorRetry?: true
    }) => {
      // isLoadingRef serializes refreshes, so only one runs at a time and there
      // is no concurrent request to guard against.
      if (isLoadingRef.current) return

      isLoadingRef.current = true
      setIsRefreshing(true)
      setLoadingMoreStatuses(true)
      setFetchError(null)

      const resetRevisionAtStart = scrollResetRevisionRef.current
      const actorIdAtStart = activeProfileIdRef.current
      let refreshActiveActorAfterDiscard = false

      try {
        const result = await getTimeline({
          timeline: Timeline.MAIN,
          network
        })
        const fetchedAt = Date.now()

        await waitForScrollRest()
        if (activeProfileIdRef.current !== actorIdAtStart) {
          refreshActiveActorAfterDiscard = true
          return
        }
        await applyFreshPage(result, options, resetRevisionAtStart, fetchedAt)
      } catch (error) {
        if (isUnauthorizedError(error)) {
          try {
            await clearAllOfflineData()
          } catch {
            // safe ignore
          }
          onUnauthorized?.()
          setFetchError('Session expired. Please sign in again.')
        } else {
          reportRequestFailure(error)
          setFetchError('Failed to load posts')
          lastFailedFetchRef.current = () =>
            refreshTimeline({
              preserveScroll: options?.preserveScroll
            })
        }
      } finally {
        setLoadingMoreStatuses(false)
        isLoadingRef.current = false
        setIsRefreshing(false)
        if (refreshActiveActorAfterDiscard && !options?.actorRetry) {
          void refreshTimelineRef.current?.({
            automatic: true,
            actorRetry: true
          })
        }
      }
    },
    [applyFreshPage, onUnauthorized, waitForScrollRest]
  )
  refreshTimelineRef.current = refreshTimeline

  const handleLoadGap = useCallback(
    async (segmentIndex: number) => {
      const seg = segmentsRef.current[segmentIndex]
      if (!seg || !seg.nextMaxStatusId) return

      setLoadingGapSegmentIndex(segmentIndex)
      try {
        const result = await getTimeline({
          timeline: Timeline.MAIN,
          network,
          maxStatusId: seg.nextMaxStatusId
        })
        setSegments((prevSegments) => {
          const merged = mergeGapPageIntoSegments({
            currentSegments: prevSegments,
            segmentIndex,
            incomingStatuses: result.statuses,
            incomingNextMaxStatusId: result.nextMaxStatusId
          })
          return merged.segments
        })
        if (result.context?.ancestorsById) {
          setCurrentTimelineContext((prev) => ({
            ancestorsById: {
              ...(prev?.ancestorsById ?? {}),
              ...result.context?.ancestorsById
            }
          }))
        }
      } catch (error) {
        if (isUnauthorizedError(error)) {
          try {
            await clearAllOfflineData()
          } catch {
            // safe ignore
          }
          onUnauthorized?.()
          setFetchError('Session expired. Please sign in again.')
        } else {
          reportRequestFailure(error)
        }
      } finally {
        setLoadingGapSegmentIndex(null)
      }
    },
    [onUnauthorized]
  )

  const handleRetry = useCallback(() => {
    setFetchError(null)
    if (lastFailedFetchRef.current) {
      void lastFailedFetchRef.current()
    }
  }, [])

  const clearScrollAnchorAndJumpToTop = useCallback(() => {
    scrollResetRevisionRef.current += 1
    if (scrollAnchorTimeoutRef.current) {
      clearTimeout(scrollAnchorTimeoutRef.current)
      scrollAnchorTimeoutRef.current = null
    }
    unseenAbove.clear()
    restoredAnchorRef.current = null
    currentScrollAnchorRef.current = null
    setPendingScrollAnchor(null)
    setIsScrolledDown(false)
    void saveOfflineScrollAnchor({
      actorId: profile.id,
      timeline: offlineTimeline,
      scrollAnchor: null
    })
    const startScrollY = typeof window !== 'undefined' ? window.scrollY : 0
    lastJumpScrollYRef.current = startScrollY
    clearScrollingToTop()
    if (startScrollY > VIEW_TOP_EDGE) {
      isScrollingToTopRef.current = true
      scrollingToTopTimeoutRef.current = setTimeout(() => {
        isScrollingToTopRef.current = false
        scrollingToTopTimeoutRef.current = null
      }, 1000)
    }
    scrollPageToTop()
    if (typeof window !== 'undefined' && window.scrollY <= VIEW_TOP_EDGE) {
      clearScrollingToTop()
    }
  }, [clearScrollingToTop, profile.id, unseenAbove])

  // The pill counts both kinds of new posts, or offers "Back to top" when
  // scrolled down with none. Posts the poll found are not loaded yet, so they
  // need a refresh; posts already loaded above (or a plain jump) only need
  // the scroll to top.
  const handleNewPostsPill = useCallback(async () => {
    if (!stagedPageRef.current && newerPostsCountRef.current === 0) {
      clearScrollAnchorAndJumpToTop()
      return
    }
    const wasScrolledDown =
      typeof window !== 'undefined' && window.scrollY > VIEW_TOP_EDGE
    clearScrollAnchorAndJumpToTop()
    if (wasScrolledDown) {
      lastScrollAtRef.current = Date.now()
      await waitForScrollRest()
      await Promise.resolve()
    }
    const page = stagedPageRef.current
    if (page) {
      stagedPageRef.current = null
      setStagedCount(0)
      setStagedHasGap(false)
      await applyFreshPage(
        page,
        { fromHeld: true },
        scrollResetRevisionRef.current
      )
    }
    if (newerPostsCountRef.current > 0) await refreshTimeline()
  }, [
    applyFreshPage,
    clearScrollAnchorAndJumpToTop,
    refreshTimeline,
    waitForScrollRest
  ])

  // Auto-reconnect refresh: the connection store fires this once per
  // transition back to online.
  useEffect(
    () =>
      onConnectionRestored(
        () => void refreshTimeline({ preserveScroll: true, automatic: true })
      ),
    [refreshTimeline]
  )

  useEffect(() => {
    if (refreshOnMount) {
      void refreshTimeline({
        preserveScroll:
          currentScrollAnchorRef.current !== null ? true : undefined,
        automatic: true
      })
    }
  }, [refreshOnMount, refreshTimeline])

  // GetStarted asks the server again on a return. The poll reads only newer
  // posts, from the top one, and a refresh adds none between two it has, so an
  // empty feed, or one of own posts only that now has posts by others among
  // them, takes the server's page as it is.
  useEffect(() => {
    const ownActorIds = [profile.id, ownBlueskyActorId]
    const current = currentStatusesRef.current
    if (
      statuses.length === 0 ||
      !showsOnlyOwnPosts(current, ownActorIds) ||
      (current.length > 0 && showsOnlyOwnPosts(statuses, ownActorIds))
    ) {
      return
    }
    // A post sent since the server read the page stays on top.
    const [newest] = statuses
    const sentSince = current.filter(
      (status) =>
        status.createdAt > newest.createdAt &&
        !statuses.some(({ id }) => id === status.id)
    )
    const nextStatuses = [...sentSince, ...statuses]
    setSegments([
      {
        statuses: nextStatuses,
        nextMaxStatusId: initialNextMaxStatusId,
        prevMinStatusId: nextStatuses[0].id
      }
    ])
    setHasMoreStatuses(true)
    lastStatusIdRef.current = initialNextMaxStatusId ?? statuses.at(-1)!.id
    setCurrentTimelineContext((previous) => ({
      ancestorsById: {
        ...previous?.ancestorsById,
        ...normalizedTimelineContext?.ancestorsById
      }
    }))
  }, [
    statuses,
    initialNextMaxStatusId,
    normalizedTimelineContext,
    profile.id,
    ownBlueskyActorId
  ])

  useEffect(() => {
    const pollNewerPosts = async () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState !== 'visible'
      ) {
        return
      }
      if (
        isLoadingRef.current ||
        isPollingRef.current ||
        getConnectionSnapshot().state !== 'online'
      ) {
        return
      }

      const stagedIds = new Set(
        (stagedPageRef.current?.statuses ?? []).map((status) => status.id)
      )
      const topStatus =
        stagedPageRef.current?.statuses[0] ?? currentStatusesRef.current[0]
      if (!topStatus) return

      isPollingRef.current = true
      try {
        const result = await getTimeline({
          timeline: Timeline.MAIN,
          network,
          minStatusId: topStatus.id,
          prevMinStatusId: topStatus.id,
          limit: POLL_PAGE_LIMIT
        })
        if (result.statuses && result.statuses.length > 0) {
          const currentIds = new Set(
            [
              ...currentStatusesRef.current,
              ...(stagedPageRef.current?.statuses ?? [])
            ].map((s) => s.id)
          )
          const freshNewCount = result.statuses.filter(
            (s) =>
              !currentIds.has(s.id) &&
              !stagedIds.has(s.id) &&
              !isPostHiddenRef.current(s)
          ).length
          if (freshNewCount > 0) {
            setNewerPostsCount(freshNewCount)
            setHasMoreNewerPosts(result.statuses.length >= POLL_PAGE_LIMIT)
          }
        }
      } catch (_error) {
        // Foreground polling failure is silent
      } finally {
        isPollingRef.current = false
      }
    }

    const interval = setInterval(() => {
      void pollNewerPosts()
    }, 15000)

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollNewerPosts()
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    return () => {
      clearInterval(interval)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    }
  }, [])

  const feedRef = useRef<HTMLElement>(null)
  const [isGetStartedHidden, setIsGetStartedHidden] = useState(() =>
    hiddenGetStartedActorIds.has(profile.id)
  )
  // A post written here ticks its step at once.
  const getStartedProgress =
    getStarted &&
    !isGetStartedHidden &&
    showsOnlyOwnPosts(currentStatuses, [profile.id, ownBlueskyActorId])
      ? {
          ...getStarted,
          hasPosted: getStarted.hasPosted || currentStatuses.length > 0
        }
      : null
  const showsGetStarted =
    getStartedProgress !== null &&
    !Object.values(getStartedProgress).every(Boolean)
  const handleGetStartedHidden = () => {
    hiddenGetStartedActorIds.add(profile.id)
    setIsGetStartedHidden(true)
    // The pressed button is gone: carry the focus to what comes after it.
    if (feedRef.current) {
      feedRef.current.tabIndex = -1
      feedRef.current.focus()
    }
  }

  const showsEmptyState =
    currentStatuses.length === 0 &&
    !isLoadingMoreStatuses &&
    !isRefreshing &&
    (!fetchError || Boolean(emptyState))

  return (
    <>
      <TimelineScrollToTopButton
        store={unseenAbove}
        polledCount={newerPostsCount + stagedCount}
        isScrolledDown={isScrolledDown}
        isLoadMoreVisible={hasMoreStatuses && isLoadMoreVisible}
      />
      <PageHeader
        // Below `md` the actions (Refresh, and the network menu of an actor
        // with a linked Bluesky account) sit at the end of the compact bar,
        // which then carries the whole header, so the borderless, full-bleed
        // composer meets the bar's hairline directly.
        flushOnMobile
        actionsInMobileBar
        // Tapping the title goes back to the newest post, as tapping a column
        // header does in Mastodon.
        title={
          <button
            type="button"
            onClick={clearScrollAnchorAndJumpToTop}
            title="Back to the newest post"
            className="cursor-pointer rounded-sm text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            Timeline
          </button>
        }
        actions={
          <div className="flex items-center gap-2">
            <AnnouncementIconButton state={announcements} />
            {hasNetworkMenu ? (
              <HeaderNetworkMenu
                label="Show posts from"
                active={network ?? 'all'}
                links={HOME_NETWORK_LINKS}
              />
            ) : null}
            <RefreshButton
              onRefresh={() => refreshTimeline()}
              refreshing={isRefreshing}
              accessibleName="Refresh timeline"
            />
          </div>
        }
        // The new-posts pill floats under the header and follows it on scroll.
        bottomSlot={
          <div className="flex justify-center">
            <NewPostsPill
              store={unseenAbove}
              polledCount={newerPostsCount + stagedCount}
              hasMorePolled={hasMoreNewerPosts || stagedHasGap}
              isScrolledDown={isScrolledDown}
              isRefreshing={isRefreshing}
              onJump={handleNewPostsPill}
            />
          </div>
        }
      />

      {/* The home timeline keeps a top composer for brand-new posts. Reply,
          quote, and edit happen inline in the feed via the shared composer,
          like every other surface. PostBox draws the card itself
          (`frameClassName`) so its failure Alert lands after the card, never
          inside it. */}
      {composerNotice}
      <div ref={inlineComposerRef}>
        <PostBox
          host={host}
          profile={profile}
          isMediaUploadEnabled={isMediaUploadEnabled}
          initialMedia={initialMedia}
          initialFiles={initialFiles}
          initialFitnessFile={initialFitnessFile}
          initialText={initialText}
          frameClassName={cn(
            POST_LIST_FRAME_CLASS,
            'p-4',
            MOBILE_FEED_SURFACE_CLASS
          )}
          showDraftsLink
          onDiscardReply={() => {}}
          onDiscardQuote={() => {}}
          onDiscardEdit={() => {}}
          onPostCreated={onStatusCreated}
          onPostUpdated={onPostUpdated}
        />
      </div>

      <div
        aria-hidden="true"
        className={cn('max-md:-mt-6', MOBILE_DIVIDER_CLASS)}
      />

      {showsGetStarted ? (
        <>
          <LazyGetStarted
            progress={getStartedProgress}
            onHidden={handleGetStartedHidden}
          />
          {currentStatuses.length > 0 ? (
            <div aria-hidden="true" className={MOBILE_DIVIDER_CLASS} />
          ) : null}
        </>
      ) : null}

      {/* The section is pulled up (`-mt-6`) so a full-bleed feed meets the
          composer's divider. The empty panel is inset, not full-bleed, so it
          keeps the normal gap instead of sitting on the hairline (a margin on
          the panel itself would collapse into the section's). */}
      <section
        ref={feedRef}
        className={cn('outline-none', !showsEmptyState && 'max-md:-mt-6')}
      >
        {currentStatuses.length > 0 ? (
          <TimelineFeed
            host={host}
            currentTime={currentTime}
            statuses={currentStatuses}
            timelineContext={currentTimelineContext}
            currentActor={profile}
            showActions
            readingGroupBoosts={readingGroupBoosts}
            isMediaUploadEnabled={isMediaUploadEnabled}
            postLineLimit={postLineLimit}
            onStatusCreated={onStatusCreated}
            onReplyCreated={onReplyCreated}
            onPostUpdated={onPostUpdated}
            onPostDeleted={onPostDeleted}
            onLikeChanged={onLikeChanged}
            onBookmarkChanged={onBookmarkChanged}
            onReactionsChanged={onReactionsChanged}
            gapAfterStatusIds={gapAfterStatusIds}
            loadingGapSegmentIndex={loadingGapSegmentIndex}
            onLoadGap={handleLoadGap}
          />
        ) : isLoadingMoreStatuses || isRefreshing ? (
          <div role="status">
            <span className="sr-only">Loading timeline</span>
            {showsGetStarted ? null : <PostListSkeleton />}
          </div>
        ) : emptyState ? (
          emptyState
        ) : fetchError || showsGetStarted ? null : (
          <TimelineEmpty isFollowing={profile.followingCount > 0} />
        )}
        {hasMoreStatuses && (
          <div
            ref={loadMoreRef}
            aria-hidden="true"
            className="h-px w-full pointer-events-none"
          />
        )}
      </section>

      {fetchError && (
        <Alert title={fetchError} onRetry={handleRetry}>
          {fetchError.includes('Session expired')
            ? 'Your session has expired. Please sign in again to continue.'
            : 'Check your connection and try again.'}
        </Alert>
      )}

      {hasMoreStatuses && (
        <LoadMoreButton
          containerRef={loadMoreRef}
          presentation="overlay"
          hasItems={currentStatuses.length > 0}
          isLoading={isLoadingMoreStatuses}
          onClick={loadMoreStatuses}
        />
      )}

      {replyToastStatus ? (
        <ReplyToast
          status={replyToastStatus}
          onDismiss={() => setReplyToastStatus(null)}
          onViewReply={(statusToView) => {
            void (async () => {
              const detailPath = await getStatusDetailPathClient(statusToView)
              if (detailPath) openStatusPath(detailPath)
            })()
          }}
        />
      ) : null}
    </>
  )
}
