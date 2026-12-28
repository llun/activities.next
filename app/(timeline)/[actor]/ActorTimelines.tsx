'use client'

import {
  Activity,
  FileText,
  Images,
  type LucideIcon,
  MessageCircle
} from 'lucide-react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  FC,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { getAccountStatusesPage, getActorStatuses } from '@/lib/client'
import {
  createPreloadable,
  runWhenIdle
} from '@/lib/components/lazy/createPreloadable'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { PostListSkeleton } from '@/lib/components/posts/PostListSkeleton'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { getListPlaceGeneration } from '@/lib/components/posts/listPlaces'
import { Posts } from '@/lib/components/posts/posts'
import {
  removeOriginalStatus,
  updateMatchingStatus,
  withBookmarkChange
} from '@/lib/components/posts/statusArray'
import { TimelineFeed } from '@/lib/components/posts/timeline-feed'
import {
  initialTimelineContext,
  mergeTimelineContext
} from '@/lib/components/posts/timelineContext'
import {
  useKeepListPlace,
  useRestoredListPlace
} from '@/lib/components/posts/useListPlace'
import { useLoadMoreOnVisible } from '@/lib/components/posts/useLoadMoreOnVisible'
import { ProfileTabStrip } from '@/lib/components/profile/ProfileTabStrip'
import { RssLink } from '@/lib/components/rss-link'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { SectionSkeleton } from '@/lib/components/surface/SectionSkeleton'
import { Button } from '@/lib/components/ui/button'
import type { GallerySubview } from '@/lib/services/gallery/galleryEntities'
import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import { isVisualAttachment } from '@/lib/types/domain/attachmentHelpers'
import {
  ProfileTab,
  ProfileTabVisibility,
  SHOW_ALL_PROFILE_TABS,
  getAvailableProfileTabs,
  parseProfileTab
} from '@/lib/types/domain/profileTabs'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { TimelineContext } from '@/lib/types/domain/timeline'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { cn } from '@/lib/utils'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

import {
  appendUniqueStatuses,
  getCreatedStatusTab,
  splitProfileFeeds
} from './profileFeedTabs'
import { useProfileFitnessFeed } from './useProfileFitnessFeed'

const loadActorMediaGallery = () =>
  import('./ActorMediaGallery').then((module) => module.ActorMediaGallery)
const loadProfileGalleryTab = () =>
  import('./ProfileGalleryTab').then((module) => module.ProfileGalleryTab)

// The default tab is posts, so the gallery panels (and the map behind the
// gallery tab) load on demand. SSR stays on: a media-only profile renders the
// gallery as its primary content. Hovering or focusing the tab bar preloads them.
const galleryFallback = (
  <SectionSkeleton sections={[3]} headings={false} descriptions={false} />
)
// The `import()`s stay inline in `dynamic()` (not the loaders above) so the
// server-rendered page records and preloads the chunks; see `createPreloadable`.
const DynamicActorMediaGallery = dynamic(
  () =>
    import('./ActorMediaGallery').then((module) => module.ActorMediaGallery),
  { loading: () => galleryFallback }
)
const DynamicProfileGalleryTab = dynamic(
  () =>
    import('./ProfileGalleryTab').then((module) => module.ProfileGalleryTab),
  { loading: () => galleryFallback }
)

// Only a merged profile has the network menu, so its dropdown stays out of
// every other profile's first load. SSR stays on, so the server's row is
// complete; after a client navigation the placeholder holds the trigger's box
// until the chunk arrives.
const ProfileNetworkMenu = dynamic(
  () =>
    import('./ProfileNetworkMenu').then((module) => module.ProfileNetworkMenu),
  {
    loading: () => (
      <span
        aria-hidden="true"
        className="skeleton ml-auto block h-10 w-44 shrink-0 rounded-md max-sm:size-11"
      />
    )
  }
)

// Render synchronously once preloaded; see `createPreloadable`. On the server
// and during hydration nothing is preloaded, so the SSR'd dynamic path renders.
const { Component: ActorMediaGallery, preload: preloadActorMediaGallery } =
  createPreloadable(loadActorMediaGallery, DynamicActorMediaGallery)
const { Component: ProfileGalleryTab, preload: preloadProfileGalleryTab } =
  createPreloadable(loadProfileGalleryTab, DynamicProfileGalleryTab)

interface Props {
  host: string
  actorId: string
  /**
   * The profile shows a cover image above the tabs. That image is the likely
   * largest contentful paint, so the posts list then keeps its media lazy.
   */
  hasHeaderImage?: boolean
  currentTime: number
  statuses: Status[]
  pinnedStatuses?: Status[]
  /**
   * A local account's statuses that open the Replies tab (the server decides
   * it from the first post of each self-reply chain); the rest are on Posts.
   * Given, the Posts and Replies tabs render through the home timeline's feed,
   * so a post and its self-replies combine into one card. Absent (a remote
   * profile), the old rule holds: replies are not on Posts (a remote profile
   * has no Replies tab), and each status is its own card through `Posts`.
   */
  repliesTabStatusIds?: string[]
  /**
   * A local account's reply-parent previews for the first page, as the home
   * and list timelines have, holding only parents the viewer may read. Each
   * later page's `context` is merged in. Absent for a remote profile.
   */
  timelineContext?: TimelineContext
  attachments: Attachment[]
  /**
   * A remote actor's feed pages through outbox collection pages
   * (`nextPageUrl`); a local account's through its stored statuses with a
   * Mastodon-style `max_id` cursor (`nextMaxStatusId`).
   */
  statusPagination?: {
    nextPageUrl: string | null
    prevPageUrl: string | null
    nextMaxStatusId?: string | null
  }
  postLineLimit?: PostLineLimit
  /**
   * The signed-in viewer's profile. When present the feed renders interactive
   * post actions (reply/boost/like/bookmark); when absent (logged-out) it
   * falls back to read-only engagement counts.
   */
  currentActor?: ActorProfile
  /** True when the signed-in viewer is looking at their own profile. */
  isCurrentUser?: boolean
  /**
   * Whether this actor has any fitness activities. Drives whether the Fitness
   * tab is offered at all (it lists the actor's public fitness posts).
   */
  hasFitnessData?: boolean
  /** The Fitness tab as an RSS feed, linked at its top. */
  fitnessFeedUrl?: string | null
  /**
   * Gallery views the viewer may open. The Gallery tab is offered whenever this
   * is non-empty.
   */
  gallerySubviews?: GallerySubview[]
  /**
   * Tabs the owner chose to show; absent means all of them. A hidden tab is
   * not offered to anyone, the owner included, and Posts is always offered.
   */
  tabVisibility?: ProfileTabVisibility
  /** `@user@domain`, for links to the posts behind gallery map points. */
  handle?: string
  mapProvider?: PublicMapProvider
  isMediaUploadEnabled?: boolean
  isPixelfed?: boolean
  isMediaService?: boolean
  isInternalAccount?: boolean
  isMediaOnly?: boolean
  /**
   * A merged profile's network: later pages are read for the same one, and
   * with `profilePath` the tab row ends in the menu that changes it.
   */
  network?: ProfileNetwork
  /** `/@user@domain`, where the network menu's links go. */
  profilePath?: string
  /** `?tab=` from the address; a tab this profile lacks opens Posts. */
  initialTab?: ProfileTab
  /** Whose media the Media tab loads more of, when not `actorId`'s. */
  mediaActorId?: string
}

const LOAD_MORE_PAGE_LIMIT = 5

/** What the profile keeps for Back, beside its lists of posts. */
interface ProfilePlaceState {
  tab: ProfileTab
  repliesTabIds: ReadonlySet<string> | null
  timelineContext: TimelineContext
  nextPageUrl: string | null
  prevPageUrl: string | null
  requireManualLoadMore: boolean
  /** The server's pins the kept ones came from. */
  pinnedSource: Status[] | undefined
  isFitnessLoaded: boolean
}

// Keeps `?tab=` in step with the open tab without a navigation, so a reload, a
// shared link and the network menu open the same tab. Posts has no entry.
const syncTabQuery = (tab: ProfileTab) => {
  const url = new URL(window.location.href)
  if (tab === 'posts') url.searchParams.delete('tab')
  else url.searchParams.set('tab', tab)
  if (url.href !== window.location.href) {
    // A null state, never `history.state`: Next takes a state carrying its
    // own marker for its own write and leaves the router on the old address,
    // which the next `router.refresh()` then puts back. It copies what it
    // needs into a null one.
    window.history.replaceState(null, '', url)
  }
}

const readAddressTab = () =>
  parseProfileTab(new URLSearchParams(window.location.search).get('tab'))

// One shared empty list, so the default prop keeps the same identity across
// renders and the memo below holds when no subviews are given.
const NO_GALLERY_SUBVIEWS: GallerySubview[] = []

export const ActorTimelines: FC<Props> = ({
  host,
  actorId,
  currentTime,
  statuses,
  pinnedStatuses,
  repliesTabStatusIds,
  timelineContext,
  attachments,
  statusPagination,
  postLineLimit,
  currentActor,
  isCurrentUser = false,
  hasFitnessData = false,
  fitnessFeedUrl,
  gallerySubviews = NO_GALLERY_SUBVIEWS,
  tabVisibility = SHOW_ALL_PROFILE_TABS,
  handle,
  mapProvider = { type: 'osm' },
  isMediaUploadEnabled,
  isPixelfed = false,
  isMediaService = false,
  isInternalAccount = true,
  isMediaOnly: isMediaOnlyProp = false,
  hasHeaderImage = false,
  network,
  profilePath,
  initialTab,
  mediaActorId
}) => {
  // A media-only profile (Pixelfed, PeerTube) is its media grid. When the
  // owner hid the Media tab it falls back to the ordinary tabs, which always
  // start on Posts, so the first view is never a hidden tab.
  const isMediaOnly =
    Boolean(isPixelfed || isMediaService || isMediaOnlyProp) &&
    tabVisibility.media
  const place = {
    listKey: `profile:${actorId}:${network ?? ''}`,
    viewerId: currentActor?.id ?? null
  }
  const restored = useRestoredListPlace<ProfilePlaceState>(
    place.listKey,
    place.viewerId
  )
  // The Media tab opens later, with media this page came with.
  const [placeGeneration] = useState(getListPlaceGeneration)
  const [currentStatuses, setCurrentStatuses] = useState<Status[]>(
    restored?.feeds.main.statuses ?? statuses
  )
  const [currentPinnedStatuses, setCurrentPinnedStatuses] = useState<Status[]>(
    restored?.feeds.pinned.statuses ?? pinnedStatuses ?? []
  )
  // A pin or unpin refreshes the page, which sends the new list.
  const [pinnedSource, setPinnedSource] = useState(
    restored ? restored.state.pinnedSource : pinnedStatuses
  )
  if (pinnedStatuses !== pinnedSource) {
    setPinnedSource(pinnedStatuses)
    setCurrentPinnedStatuses(pinnedStatuses ?? [])
  }
  // Null for a remote profile, whose tabs split on "is it a reply" alone.
  const [currentRepliesTabIds, setCurrentRepliesTabIds] =
    useState<ReadonlySet<string> | null>(() =>
      restored
        ? restored.state.repliesTabIds
        : repliesTabStatusIds
          ? new Set(repliesTabStatusIds)
          : null
    )
  const combinesSelfThreads = currentRepliesTabIds !== null
  const [currentTimelineContext, setCurrentTimelineContext] =
    useState<TimelineContext>(
      () =>
        restored?.state.timelineContext ??
        initialTimelineContext(timelineContext)
    )
  const [currentStatusPagination, setCurrentStatusPagination] = useState(
    restored
      ? {
          nextPageUrl: restored.state.nextPageUrl,
          prevPageUrl: restored.state.prevPageUrl,
          nextMaxStatusId: restored.feeds.main.cursor
        }
      : {
          nextPageUrl: statusPagination?.nextPageUrl ?? null,
          prevPageUrl: statusPagination?.prevPageUrl ?? null,
          nextMaxStatusId: statusPagination?.nextMaxStatusId ?? null
        }
  )
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] =
    useState<boolean>(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [requireManualLoadMore, setRequireManualLoadMore] = useState<boolean>(
    restored?.state.requireManualLoadMore ?? false
  )
  const loadMoreRef = useRef<HTMLDivElement>(null)
  const isLoadingRef = useRef<boolean>(false)

  const showActions = Boolean(currentActor)
  // Same rule as ProfileGalleryTab: an album link needs the handle, so without
  // one the tab would open blank.
  const visibleGallerySubviews = useMemo(
    () =>
      handle
        ? gallerySubviews
        : gallerySubviews.filter((id) => id !== 'albums'),
    [handle, gallerySubviews]
  )

  const mediaAttachments = useMemo(() => {
    const statusAttachments = currentStatuses
      .flatMap((status) =>
        status.type === StatusType.enum.Note ? status.attachments : []
      )
      .filter(isVisualAttachment)
    if (attachments.length === 0) {
      return statusAttachments
    }
    const seenIds = new Set(attachments.map((a) => a.id))
    const newAttachments = statusAttachments.filter((a) => !seenIds.has(a.id))
    return newAttachments.length > 0
      ? [...attachments, ...newAttachments]
      : attachments
  }, [attachments, currentStatuses])

  const hasLoadedMedia =
    attachments.length > 0 ||
    currentStatuses.some(
      (s) => s.type === StatusType.enum.Note && s.attachments.length > 0
    )

  const availableTabs = useMemo(
    () =>
      getAvailableProfileTabs({
        tabVisibility,
        isInternalAccount: Boolean(isInternalAccount),
        content: {
          hasMedia: mediaAttachments.length > 0,
          hasGallery: visibleGallerySubviews.length > 0,
          hasFitness: Boolean(hasFitnessData)
        }
      }),
    [
      tabVisibility,
      isInternalAccount,
      mediaAttachments,
      visibleGallerySubviews,
      hasFitnessData
    ]
  )

  const hasMedia = availableTabs.includes('media')
  const showGalleryTab = availableTabs.includes('gallery')
  const showFitnessTab = availableTabs.includes('fitness')
  const showRepliesTab = availableTabs.includes('replies')

  // Warm only the gallery panels this profile has a tab for, at idle, so
  // switching to one renders at once instead of waiting out the Suspense reveal
  // throttle.
  const hasGalleryPanelTab = hasMedia || showGalleryTab
  const preloadGalleryPanels = useCallback(() => {
    if (hasMedia) void preloadActorMediaGallery()
    if (showGalleryTab) void preloadProfileGalleryTab()
  }, [hasMedia, showGalleryTab])
  useEffect(() => {
    if (!hasGalleryPanelTab) return
    return runWhenIdle(preloadGalleryPanels)
  }, [hasGalleryPanelTab, preloadGalleryPanels])

  const [activeTab, setActiveTab] = useState<ProfileTab>(
    restored?.state.tab ?? (isMediaOnly ? 'media' : (initialTab ?? 'posts'))
  )
  const handleTabChange = useCallback((tab: ProfileTab) => {
    setActiveTab(tab)
    syncTabQuery(tab)
  }, [])
  // The address names the tab whenever it changes under the feed (a link to
  // the bare profile from another tab) and when the feed mounts on a page the
  // router kept, where `initialTab` can be older than the address. A tab this
  // profile or network lacks opens Posts and leaves the address, so a tab
  // that turns up later (a loaded page brings the first photo) is not jumped
  // to. Read from the address itself: the hook only says that it changed.
  const hasTabStrip = !isMediaOnly && availableTabs.length > 1
  const addressSearch = useSearchParams()
  const availableTabsKey = availableTabs.join()
  useEffect(() => {
    const requested = readAddressTab()
    const tab =
      hasTabStrip &&
      requested &&
      availableTabsKey.split(',').includes(requested)
        ? requested
        : 'posts'
    if (hasTabStrip) setActiveTab(tab)
    syncTabQuery(tab)
  }, [addressSearch, availableTabsKey, hasTabStrip])

  const effectiveActiveTab = useMemo(() => {
    if (availableTabs.includes(activeTab)) {
      return activeTab
    }
    return 'posts'
  }, [availableTabs, activeTab])

  const { posts: postStatuses, replies: replyStatuses } = useMemo(
    () => splitProfileFeeds(currentStatuses, currentRepliesTabIds),
    [currentStatuses, currentRepliesTabIds]
  )
  const isFitnessTabOpen = showFitnessTab && effectiveActiveTab === 'fitness'
  const {
    feed: fitnessFeed,
    isLoading: isLoadingFitness,
    hasError: hasFitnessError,
    load: loadFitness,
    updateStatuses: updateFitnessStatuses
  } = useProfileFitnessFeed({
    actorId,
    isOpen: isFitnessTabOpen,
    initialFeed: restored
      ? { ...restored.feeds.fitness, isLoaded: restored.state.isFitnessLoaded }
      : undefined
  })
  useKeepListPlace<ProfilePlaceState>({
    ...place,
    getContent: () => ({
      feeds: {
        main: {
          statuses: currentStatuses,
          cursor: currentStatusPagination.nextMaxStatusId
        },
        pinned: { statuses: currentPinnedStatuses, cursor: null },
        fitness: { statuses: fitnessFeed.statuses, cursor: fitnessFeed.cursor }
      },
      state: {
        tab: activeTab,
        repliesTabIds: currentRepliesTabIds,
        timelineContext: currentTimelineContext,
        nextPageUrl: currentStatusPagination.nextPageUrl,
        prevPageUrl: currentStatusPagination.prevPageUrl,
        requireManualLoadMore,
        pinnedSource,
        isFitnessLoaded: fitnessFeed.isLoaded
      }
    })
  })
  const { loadMoreRef: fitnessLoadMoreRef } = useLoadMoreOnVisible({
    enabled:
      isFitnessTabOpen &&
      fitnessFeed.statuses.length > 0 &&
      !isLoadingFitness &&
      !hasFitnessError,
    onLoadMore: loadFitness
  })

  // The status cursor (outbox page or `max_id`) feeds the post and reply
  // feeds (both derived from the loaded status list), so the standalone load
  // more control is offered on those tabs. For media-only profiles, the media
  // grid is the status feed, so it also paginates via this cursor.
  const canLoadMore =
    Boolean(
      currentStatusPagination.nextPageUrl ||
      currentStatusPagination.nextMaxStatusId
    ) &&
    (isMediaOnly
      ? activeTab === 'media'
      : effectiveActiveTab === 'posts' ||
        (showRepliesTab && effectiveActiveTab === 'replies'))

  // Read through refs so `handleStatusCreated` keeps one identity (memoized
  // post rows would otherwise all re-render on every status change).
  const currentStatusesRef = useRef(currentStatuses)
  const currentRepliesTabIdsRef = useRef(currentRepliesTabIds)
  useLayoutEffect(() => {
    currentStatusesRef.current = currentStatuses
    currentRepliesTabIdsRef.current = currentRepliesTabIds
  }, [currentStatuses, currentRepliesTabIds])

  const handleStatusCreated = useCallback(
    (status: Status) => {
      // A reply or quote of another actor's post is the viewer's own status and
      // does not belong in that actor's feed. On the viewer's own profile,
      // though, the new status is theirs — surface it right away instead of
      // waiting for a reload, on the tab the server would put it on.
      if (!isCurrentUser) return
      const repliesTabIds = currentRepliesTabIdsRef.current
      if (
        repliesTabIds &&
        getCreatedStatusTab(
          status,
          currentStatusesRef.current,
          repliesTabIds
        ) === 'replies'
      ) {
        setCurrentRepliesTabIds((previous) =>
          previous ? new Set([...previous, status.id]) : previous
        )
      }
      setCurrentStatuses((previousStatuses) => [status, ...previousStatuses])
    },
    [isCurrentUser]
  )

  // The pinned and Fitness lists show posts the feed can show too, so every
  // change to a post is applied to all three.
  const updateAllLists = useCallback(
    (update: (previousStatuses: Status[]) => Status[]) => {
      setCurrentStatuses(update)
      setCurrentPinnedStatuses(update)
      updateFitnessStatuses(update)
    },
    [updateFitnessStatuses]
  )

  const handlePostUpdated = useCallback(
    (updatedStatus: Status) => {
      // Announce-aware (like handlePostDeleted): also refreshes a boost row whose
      // original was the edited post. An edited status is always a note/poll.
      updateAllLists((previousStatuses) =>
        updateMatchingStatus(
          previousStatuses,
          updatedStatus.id,
          () => updatedStatus as StatusNote | StatusPoll
        )
      )
    },
    [updateAllLists]
  )

  const handlePostDeleted = useCallback(
    (status: Status) => {
      const remainingStatuses = removeOriginalStatus(
        currentStatusesRef.current,
        status.id
      )
      updateAllLists((previousStatuses) =>
        removeOriginalStatus(previousStatuses, status.id)
      )
      // The database ignores a `max_id` that matches no row, so a cursor on
      // the deleted post would restart paging from the newest page. Step back
      // to the last post still loaded instead.
      setCurrentStatusPagination((previous) =>
        previous.nextMaxStatusId === status.id
          ? {
              ...previous,
              nextMaxStatusId: remainingStatuses.at(-1)?.id ?? null
            }
          : previous
      )
    },
    [updateAllLists]
  )

  const handleLikeChanged = useCallback(
    (status: StatusNote | StatusPoll, isLiked: boolean) => {
      updateAllLists((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) => ({
          ...target,
          isActorLiked: isLiked,
          totalLikes: isLiked
            ? target.totalLikes + 1
            : Math.max(0, target.totalLikes - 1)
        }))
      )
    },
    [updateAllLists]
  )

  const handleBookmarkChanged = useCallback(
    (
      status: StatusNote | StatusPoll,
      isBookmarked: boolean,
      folderId?: string | null
    ) => {
      updateAllLists((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) =>
          withBookmarkChange(target, isBookmarked, folderId)
        )
      )
    },
    [updateAllLists]
  )

  // Reactions have to be synced alongside likes and bookmarks: those handlers
  // replace the status object in this page's own copy, which re-renders the
  // reaction row from its (now stale) `reactions` prop and would otherwise
  // revert a chip the viewer just added.
  const handleReactionsChanged = useCallback(
    (status: StatusNote | StatusPoll, reactions: StatusReaction[]) => {
      updateAllLists((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) => ({
          ...target,
          reactions
        }))
      )
    },
    [updateAllLists]
  )

  const loadMoreStatuses = useCallback(async () => {
    const { nextPageUrl, nextMaxStatusId } = currentStatusPagination
    if (isLoadingRef.current || (!nextPageUrl && !nextMaxStatusId)) return

    isLoadingRef.current = true
    setLoadingMoreStatuses(true)
    setLoadMoreError(null)
    try {
      if (nextMaxStatusId) {
        const result = await getAccountStatusesPage({
          actorId,
          maxStatusId: nextMaxStatusId,
          network
        })
        setCurrentStatusPagination((previous) => ({
          ...previous,
          // A cursor that did not move would fetch the same page forever.
          nextMaxStatusId:
            result.nextMaxStatusId === nextMaxStatusId
              ? null
              : result.nextMaxStatusId
        }))
        if (result.statuses.length > 0) {
          setCurrentStatuses((previousStatuses) =>
            appendUniqueStatuses(previousStatuses, result.statuses)
          )
        }
        setCurrentTimelineContext((previous) =>
          mergeTimelineContext(previous, result.context)
        )
        if (result.repliesTabStatusIds.length > 0) {
          setCurrentRepliesTabIds((previous) =>
            previous
              ? new Set([...previous, ...result.repliesTabStatusIds])
              : previous
          )
        }
        return
      }

      let pageUrl: string | null = nextPageUrl
      let prevPageUrl: string | null = currentStatusPagination.prevPageUrl
      let nextStatuses: Status[] = []
      const visitedPageUrls = new Set<string>()

      for (
        let loadedPages = 0;
        pageUrl && loadedPages < LOAD_MORE_PAGE_LIMIT;
        loadedPages += 1
      ) {
        if (visitedPageUrls.has(pageUrl)) {
          pageUrl = null
          break
        }
        visitedPageUrls.add(pageUrl)
        const result = await getActorStatuses({
          actorId,
          pageUrl
        })

        pageUrl =
          result.nextPageUrl && !visitedPageUrls.has(result.nextPageUrl)
            ? result.nextPageUrl
            : null
        prevPageUrl = result.prevPageUrl
        if (result.statuses.length > 0) {
          nextStatuses = result.statuses
          break
        }
      }

      const isCompletelyEmpty =
        nextStatuses.length === 0 &&
        currentStatuses.length === 0 &&
        mediaAttachments.length === 0

      if (
        nextStatuses.length === 0 &&
        (currentStatuses.length > 0 || mediaAttachments.length > 0)
      ) {
        setRequireManualLoadMore(true)
      } else {
        setRequireManualLoadMore(false)
      }

      setCurrentStatusPagination((previous) => ({
        ...previous,
        nextPageUrl: isCompletelyEmpty ? null : pageUrl,
        prevPageUrl
      }))
      if (nextStatuses.length > 0) {
        setCurrentStatuses((previousStatuses) =>
          appendUniqueStatuses(previousStatuses, nextStatuses)
        )
      }
    } catch (_error) {
      setLoadMoreError('Failed to load more posts')
    } finally {
      isLoadingRef.current = false
      setLoadingMoreStatuses(false)
    }
  }, [
    actorId,
    currentStatusPagination,
    currentStatuses.length,
    mediaAttachments.length
  ])

  const handleManualLoadMore = useCallback(() => {
    setRequireManualLoadMore(false)
    loadMoreStatuses()
  }, [loadMoreStatuses])

  useEffect(() => {
    const loadMoreElement = loadMoreRef.current
    if (!loadMoreElement) return
    if (typeof IntersectionObserver === 'undefined') return
    if (loadMoreError) return
    if (requireManualLoadMore) return
    // Don't auto-trigger infinite scroll on an empty feed — let the user click "Load more"
    if (currentStatuses.length === 0 && mediaAttachments.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        const [entry] = entries
        if (entry.isIntersecting) {
          loadMoreStatuses()
        }
      },
      {
        root: null,
        rootMargin: '0px',
        threshold: 0.1
      }
    )

    observer.observe(loadMoreElement)
    return () => {
      observer.disconnect()
    }
  }, [
    loadMoreStatuses,
    canLoadMore,
    loadMoreError,
    requireManualLoadMore,
    currentStatuses.length,
    mediaAttachments.length
  ])

  const renderFeed = (
    feedStatuses: Status[],
    empty: { icon: LucideIcon; title: string; hint: string },
    {
      prioritizeFirstMedia = false,
      combineSelfThreads = false
    }: { prioritizeFirstMedia?: boolean; combineSelfThreads?: boolean } = {}
  ) =>
    feedStatuses.length === 0 ? (
      <EmptyState icon={empty.icon} title={empty.title}>
        {empty.hint}
      </EmptyState>
    ) : combineSelfThreads ? (
      // The home timeline's feed and grouping, so a post and its self-replies
      // are one card exactly as on Home (long threads collapse the same way).
      // Boosts stay individual cards: no carousel on a profile. Replies show
      // their parent's preview from the server's viewer-scoped context.
      <TimelineFeed
        host={host}
        currentTime={currentTime}
        statuses={feedStatuses}
        timelineContext={currentTimelineContext}
        prioritizeFirstMedia={prioritizeFirstMedia}
        currentActor={currentActor}
        showActions={showActions}
        showReadOnlyStats={!showActions}
        isMediaUploadEnabled={isMediaUploadEnabled}
        postLineLimit={postLineLimit}
        onStatusCreated={handleStatusCreated}
        onPostUpdated={handlePostUpdated}
        onPostDeleted={handlePostDeleted}
        onLikeChanged={handleLikeChanged}
        onBookmarkChanged={handleBookmarkChanged}
        onReactionsChanged={handleReactionsChanged}
      />
    ) : (
      <Posts
        host={host}
        currentTime={currentTime}
        statuses={feedStatuses}
        prioritizeFirstMedia={prioritizeFirstMedia}
        currentActor={currentActor}
        showActions={showActions}
        showReadOnlyStats={!showActions}
        isMediaUploadEnabled={isMediaUploadEnabled}
        postLineLimit={postLineLimit}
        onStatusCreated={handleStatusCreated}
        onPostUpdated={handlePostUpdated}
        onPostDeleted={handlePostDeleted}
        onLikeChanged={handleLikeChanged}
        onBookmarkChanged={handleBookmarkChanged}
        onReactionsChanged={handleReactionsChanged}
      />
    )

  const noPosts = {
    icon: FileText,
    title: 'No posts yet',
    hint: isCurrentUser
      ? 'Posts you write show up here.'
      : 'Posts show up here once they write something.'
  }
  const noReplies = {
    icon: MessageCircle,
    title: 'No replies yet',
    hint: isCurrentUser
      ? 'Your replies to other people show up here.'
      : 'Replies to other people show up here.'
  }
  const noFitness = {
    icon: Activity,
    title: 'No fitness activities yet',
    hint: 'Activities shared as posts show up here.'
  }

  // Pinned posts open the Posts tab; the feed follows, and its empty state
  // shows only when there are no pins either.
  const renderPostsTab = () => {
    const hasPins = currentPinnedStatuses.length > 0
    return (
      <div className="space-y-4">
        {hasPins ? (
          <Posts
            host={host}
            currentTime={currentTime}
            statuses={currentPinnedStatuses}
            isPinned
            prioritizeFirstMedia={!hasHeaderImage}
            currentActor={currentActor}
            showActions={showActions}
            showReadOnlyStats={!showActions}
            isMediaUploadEnabled={isMediaUploadEnabled}
            postLineLimit={postLineLimit}
            onStatusCreated={handleStatusCreated}
            onPostUpdated={handlePostUpdated}
            onPostDeleted={handlePostDeleted}
            onLikeChanged={handleLikeChanged}
            onBookmarkChanged={handleBookmarkChanged}
            onReactionsChanged={handleReactionsChanged}
          />
        ) : null}
        {!hasPins || postStatuses.length > 0
          ? renderFeed(postStatuses, noPosts, {
              prioritizeFirstMedia: !hasHeaderImage && !hasPins,
              combineSelfThreads: combinesSelfThreads
            })
          : null}
      </div>
    )
  }

  // The empty state shows only once the server has said there is nothing.
  const renderFitnessFeed = () => {
    if (!fitnessFeed.isLoaded && !hasFitnessError) {
      return (
        <div role="status">
          <span className="sr-only">Loading fitness activities</span>
          <PostListSkeleton />
        </div>
      )
    }
    const canLoadFitness = Boolean(fitnessFeed.cursor) || hasFitnessError
    return (
      <>
        {fitnessFeed.statuses.length > 0 || !canLoadFitness
          ? renderFeed(fitnessFeed.statuses, noFitness)
          : null}
        {canLoadFitness ? (
          <LoadMoreButton
            containerRef={fitnessLoadMoreRef}
            isLoading={isLoadingFitness}
            error={
              hasFitnessError ? 'Failed to load fitness activities' : undefined
            }
            onClick={loadFitness}
          />
        ) : null}
      </>
    )
  }

  // Posts and replies page through the outbox cursor with Load more;
  // a failed page says so above the button, which is also the way to retry.
  const loadMoreControl = canLoadMore ? (
    <>
      {loadMoreError ? (
        <Alert title={loadMoreError}>Please try again.</Alert>
      ) : null}
      <LoadMoreButton
        containerRef={loadMoreRef}
        isLoading={isLoadingMoreStatuses}
        onClick={handleManualLoadMore}
      />
    </>
  ) : null

  // One row: the section tabs, then a merged profile's network menu. Either
  // can be missing (a profile with one tab, a profile that is not merged).
  // A menu chunk that fails to load says so on a line above the row (the
  // alert makes the row wrap) instead of taking the whole profile down.
  const networkMenu =
    network && profilePath ? (
      <LazyChunkBoundary className="order-first basis-full">
        <ProfileNetworkMenu
          path={profilePath}
          active={network}
          tab={effectiveActiveTab}
        />
      </LazyChunkBoundary>
    ) : null
  const controlRow =
    hasTabStrip || networkMenu ? (
      <div
        className="flex items-center gap-2 has-data-[slot=alert]:flex-wrap"
        onPointerEnter={hasGalleryPanelTab ? preloadGalleryPanels : undefined}
        onFocus={hasGalleryPanelTab ? preloadGalleryPanels : undefined}
      >
        {hasTabStrip ? (
          <ProfileTabStrip
            tabs={availableTabs}
            value={effectiveActiveTab}
            onValueChange={handleTabChange}
            className={cn(
              // A phone's track takes the row's width and scrolls inside it.
              'max-sm:min-w-0 max-sm:flex-1',
              // Four tabs still fit a phone beside the menu's icon button.
              networkMenu && 'max-sm:*:px-3'
            )}
          />
        ) : null}
        {networkMenu}
      </div>
    ) : null

  if (isMediaOnly) {
    return (
      <div className="space-y-4">
        {controlRow}
        {hasLoadedMedia ? (
          <LazyChunkBoundary>
            <ActorMediaGallery
              actorId={actorId}
              viewerId={currentActor?.id}
              placeGeneration={placeGeneration}
              initialAttachments={attachments}
              statuses={currentStatuses}
              isPixelfed={isPixelfed}
              isMediaOnly={isMediaOnly}
            />
          </LazyChunkBoundary>
        ) : (
          <EmptyState icon={Images} title="No media yet">
            Photos and videos show up here.
          </EmptyState>
        )}

        {loadMoreControl}
      </div>
    )
  }

  if (!hasTabStrip) {
    return (
      <div className="space-y-4">
        {controlRow}
        {renderPostsTab()}

        {loadMoreControl}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {controlRow}

      {effectiveActiveTab === 'posts' && renderPostsTab()}

      {effectiveActiveTab === 'replies' &&
        showRepliesTab &&
        renderFeed(replyStatuses, noReplies, {
          combineSelfThreads: combinesSelfThreads
        })}

      {effectiveActiveTab === 'media' && hasMedia && (
        <LazyChunkBoundary>
          <ActorMediaGallery
            actorId={mediaActorId ?? actorId}
            network={network === 'all' ? network : undefined}
            viewerId={currentActor?.id}
            placeGeneration={placeGeneration}
            initialAttachments={mediaAttachments}
            statuses={currentStatuses}
            isPixelfed={false}
          />
        </LazyChunkBoundary>
      )}

      {effectiveActiveTab === 'gallery' && showGalleryTab && (
        <LazyChunkBoundary>
          <ProfileGalleryTab
            actorId={actorId}
            handle={handle}
            subviews={gallerySubviews}
            isCurrentUser={isCurrentUser}
            mapProvider={mapProvider}
            viewerId={currentActor?.id}
          />
        </LazyChunkBoundary>
      )}

      {effectiveActiveTab === 'fitness' && showFitnessTab && (
        <div className="space-y-4">
          {isCurrentUser || fitnessFeedUrl ? (
            <div className="flex justify-end gap-2">
              {isCurrentUser ? (
                <Button variant="outline" asChild>
                  <Link href="/fitness">
                    <Activity className="size-4" aria-hidden="true" />
                    Fitness dashboard
                  </Link>
                </Button>
              ) : null}
              {fitnessFeedUrl ? (
                <RssLink href={fitnessFeedUrl} label="Fitness RSS feed" />
              ) : null}
            </div>
          ) : null}
          {renderFitnessFeed()}
        </div>
      )}

      {loadMoreControl}
    </div>
  )
}
