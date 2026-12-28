'use client'

import { Bookmark, Folder, FolderCog, FolderPlus, Inbox } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import {
  FC,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { flushSync } from 'react-dom'

import { bookmarkStatus, getBookmarks } from '@/lib/client'
import { fileStatusInBookmarkFolder } from '@/lib/client/bookmarkFolders'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import {
  seedBookmarkFolders,
  useBookmarkFolders
} from '@/lib/components/bookmarks/bookmarkFolderStore'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { PageHeader } from '@/lib/components/page-header'
import { PostListSkeleton } from '@/lib/components/posts/PostListSkeleton'
import { Posts } from '@/lib/components/posts/posts'
import { RemovedPostRow } from '@/lib/components/posts/removed-post-row'
import {
  removeOriginalStatus,
  updateMatchingStatus,
  withBookmarkChange
} from '@/lib/components/posts/statusArray'
import {
  useKeepListPlace,
  useRestoredListPlace
} from '@/lib/components/posts/useListPlace'
import { useLoadMoreOnVisible } from '@/lib/components/posts/useLoadMoreOnVisible'
import { ScrollToTopButton } from '@/lib/components/scroll-to-top-button'
import {
  SectionNavSelect,
  type SectionNavSelectTab
} from '@/lib/components/section-nav-select'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import type { BookmarkFolderEntity } from '@/lib/services/bookmarks/bookmarkFolders'
import {
  ALL_BOOKMARKS,
  UNFILED_BOOKMARK_FOLDER
} from '@/lib/services/bookmarks/constants'
import { resolveBookmarkView } from '@/lib/services/bookmarks/resolveBookmarkView'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType, getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'

import { BookmarkFoldersDialog } from './BookmarkFoldersDialog'

const MAX_EMPTY_BOOKMARK_CONTINUATIONS = 5
// One instance, so the seeding effect below does not rerun on every render.
const NO_FOLDERS: BookmarkFolderEntity[] = []

// What the API's `folder_id` takes for a view; All bookmarks sends none.
const toFolderParam = (view: string) =>
  view === ALL_BOOKMARKS ? undefined : view

// Whether a bookmark filed in `folderId` (null: unfiled) belongs in `view`.
const isInView = (view: string, folderId: string | null) =>
  view === ALL_BOOKMARKS ||
  (view === UNFILED_BOOKMARK_FOLDER ? folderId === null : folderId === view)

// `status` with a deleted folder's id gone, the original of a boost included.
const clearBookmarkFolder = (status: Status, folderId: string): Status => {
  if (status.type === StatusType.enum.Announce) {
    const original = clearBookmarkFolder(status.originalStatus, folderId)
    return original === status.originalStatus
      ? status
      : ({ ...status, originalStatus: original } as Status)
  }
  return status.bookmarkFolderId === folderId
    ? { ...status, bookmarkFolderId: null }
    : status
}

// Keeps `?folder=` in step with the view without a navigation: the feed is
// filtered in place, and a reload or a shared link opens the same view.
const syncFolderQuery = (view: string) => {
  const url = new URL(window.location.href)
  if (view === ALL_BOOKMARKS) url.searchParams.delete('folder')
  else url.searchParams.set('folder', view)
  if (url.href !== window.location.href) {
    // A null state, never `history.state`: Next takes a state carrying its
    // own marker for its own write and leaves the router on the old address,
    // which the next `router.refresh()` then puts back.
    window.history.replaceState(null, '', url)
  }
}

// The view the address names; a repeated parameter names none, as on the
// server.
const readAddressFolder = (folders: BookmarkFolderEntity[]) => {
  const requested = new URLSearchParams(window.location.search).getAll('folder')
  return resolveBookmarkView(
    requested.length === 1 ? requested[0] : requested,
    folders
  )
}

interface BookmarksTimelineProps {
  host: string
  statuses: Status[]
  initialNextMaxBookmarkId?: string | null
  currentTime: number
  currentActor: ActorProfile
  isMediaUploadEnabled?: boolean
  postLineLimit?: PostLineLimit
  /** The viewer's folders, by name. */
  folders?: BookmarkFolderEntity[]
  /** All bookmarks, `none` (unfiled) or a folder id. */
  initialFolder?: string
}

export const BookmarksTimeline: FC<BookmarksTimelineProps> = ({
  host,
  statuses,
  initialNextMaxBookmarkId = null,
  currentTime,
  currentActor,
  isMediaUploadEnabled,
  postLineLimit,
  folders: initialFolders = NO_FOLDERS,
  initialFolder = ALL_BOOKMARKS
}) => {
  const place = { listKey: 'saved', viewerId: currentActor.id }
  const restored = useRestoredListPlace<{ view: string; hasMore: boolean }>(
    place.listKey,
    place.viewerId
  )
  const startView = restored?.state.view ?? initialFolder
  // A post taken out of the view on its own page is not listed any more.
  const [currentStatuses, setCurrentStatuses] = useState<Status[]>(
    () =>
      restored?.feeds.main.statuses.filter((status) => {
        const original = getOriginalStatus(status)
        return (
          original.isActorBookmarked &&
          isInView(startView, original.bookmarkFolderId ?? null)
        )
      }) ?? statuses
  )
  const [view, setView] = useState(startView)
  const viewRef = useRef(startView)
  const [isSwitching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState(false)
  const [isManaging, setManaging] = useState(false)

  // The page's own folder list seeds the store every ⋯ menu reads, and every
  // folder write goes back through the store.
  const folderStore = useBookmarkFolders(currentActor.id)
  const folders =
    folderStore.status === 'loaded' ? folderStore.folders : initialFolders
  useEffect(() => {
    seedBookmarkFolders(currentActor.id, initialFolders)
  }, [currentActor.id, initialFolders])
  const [hasMoreStatuses, setHasMoreStatuses] = useState<boolean>(
    restored?.state.hasMore ?? Boolean(initialNextMaxBookmarkId)
  )
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] =
    useState<boolean>(false)
  const isLoadingRef = useRef<boolean>(false)
  const lastBookmarkIdRef = useRef<string | null>(
    restored ? restored.feeds.main.cursor : initialNextMaxBookmarkId
  )
  // Bumped by every first-page load (`loadView`): a page that was in flight
  // when the feed was reset belongs to the old feed, even for the same view.
  const requestRef = useRef(0)

  const onPostDeleted = useCallback((status: Status) => {
    setCurrentStatuses((previousStatuses) =>
      removeOriginalStatus(previousStatuses, status.id)
    )
  }, [])

  const onPostUpdated = useCallback((status: Status) => {
    setCurrentStatuses((previousStatuses) =>
      updateMatchingStatus(
        previousStatuses,
        status.id,
        () => status as StatusNote | StatusPoll
      )
    )
  }, [])

  // Posts unsaved on this page, with the folder each was filed in: each stays
  // as a "Removed · Undo" row in its place until the view changes, so a
  // mis-tap is one tap to put right.
  const [unsaved, setUnsaved] = useState<ReadonlyMap<string, string | null>>(
    () => new Map()
  )
  // A post still unsaved is kept as unsaved, which the list leaves out on Back,
  // unless an Undo that is still running saves it again by then. A view still
  // on its way is not kept.
  useKeepListPlace({
    ...place,
    getContent: () =>
      isSwitching || switchError
        ? null
        : {
            feeds: {
              main: {
                statuses: currentStatuses,
                cursor: lastBookmarkIdRef.current
              }
            },
            state: { view, hasMore: hasMoreStatuses }
          }
  })
  const onBookmarkChanged = useCallback(
    (
      status: StatusNote | StatusPoll,
      isBookmarked: boolean,
      folderId?: string | null
    ) => {
      if (!isBookmarked) {
        // `status` is the row's post as listed, so it still names its folder.
        setUnsaved((previous) =>
          new Map(previous).set(status.id, status.bookmarkFolderId ?? null)
        )
        return
      }
      // Filed out of the folder on screen: it leaves the view.
      if (folderId !== undefined && !isInView(viewRef.current, folderId)) {
        setCurrentStatuses((previousStatuses) =>
          removeOriginalStatus(previousStatuses, status.id)
        )
      } else {
        setCurrentStatuses((previousStatuses) =>
          updateMatchingStatus(previousStatuses, status.id, (target) =>
            withBookmarkChange(target, isBookmarked, folderId)
          )
        )
      }
    },
    []
  )

  // Saves it again, into the folder it was in. When that folder was deleted
  // since (404), it is saved unfiled instead, and the row and the view follow;
  // any other failure is shown in the row.
  const undoUnsave = useCallback(
    async (statusId: string, folderId: string | null) => {
      let savedIn = folderId
      if (folderId) {
        const status = await fileStatusInBookmarkFolder({ statusId, folderId })
        if (status === 404) {
          if (!(await bookmarkStatus({ statusId }))) {
            throw new Error('Could not save the post again')
          }
          savedIn = null
        } else if (status < 200 || status >= 300) {
          throw new Error('Could not save the post again')
        }
      } else if (!(await bookmarkStatus({ statusId }))) {
        throw new Error('Could not save the post again')
      }
      updateListPlaces(statusId, (target) =>
        withBookmarkChange(target, true, savedIn)
      )
      flushSync(() => {
        if (savedIn !== folderId) {
          setCurrentStatuses((previousStatuses) =>
            isInView(viewRef.current, savedIn)
              ? updateMatchingStatus(previousStatuses, statusId, (target) =>
                  withBookmarkChange(target, true, savedIn)
                )
              : removeOriginalStatus(previousStatuses, statusId)
          )
        }
        setUnsaved((previous) => {
          const next = new Map(previous)
          next.delete(statusId)
          return next
        })
      })
    },
    []
  )

  const renderReplacement = useCallback(
    (status: Status) => {
      const statusId = getOriginalStatus(status).id
      if (!unsaved.has(statusId)) return null
      const folderId = unsaved.get(statusId) ?? null
      return (
        <RemovedPostRow
          rowStatusId={status.id}
          restoreFocusTo="bookmark"
          message="Removed from saved posts."
          failureMessage="Couldn’t save it again."
          onUndo={() => undoUnsave(statusId, folderId)}
        />
      )
    },
    [unsaved, undoUnsave]
  )

  const onLikeChanged = useCallback(
    (status: StatusNote | StatusPoll, isLiked: boolean) => {
      setCurrentStatuses((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) => ({
          ...target,
          isActorLiked: isLiked,
          totalLikes: isLiked
            ? target.totalLikes + 1
            : Math.max(0, target.totalLikes - 1)
        }))
      )
    },
    []
  )

  const onReactionsChanged = useCallback(
    (status: StatusNote | StatusPoll, reactions: StatusReaction[]) => {
      setCurrentStatuses((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) => ({
          ...target,
          reactions
        }))
      )
    },
    []
  )

  const loadMoreStatuses = useCallback(async () => {
    let nextBookmarkId = lastBookmarkIdRef.current
    if (isLoadingRef.current || !nextBookmarkId) return

    isLoadingRef.current = true
    setLoadingMoreStatuses(true)
    setLoadMoreError(false)
    try {
      let emptyContinuations = 0

      const loadingView = viewRef.current
      const request = requestRef.current
      while (nextBookmarkId) {
        const result = await getBookmarks({
          maxBookmarkId: nextBookmarkId,
          folderId: toFolderParam(loadingView)
        })
        // The feed was reset meanwhile (a switch, or this view read again):
        // this page and its cursor are not the feed's any more.
        if (requestRef.current !== request) return

        lastBookmarkIdRef.current = result.nextMaxBookmarkId

        if (result.statuses.length > 0) {
          setHasMoreStatuses(Boolean(result.nextMaxBookmarkId))
          setCurrentStatuses((previousStatuses) => [
            ...previousStatuses,
            ...result.statuses
          ])
          return
        }

        if (!result.nextMaxBookmarkId) {
          setHasMoreStatuses(false)
          return
        }

        emptyContinuations++
        if (emptyContinuations >= MAX_EMPTY_BOOKMARK_CONTINUATIONS) {
          setHasMoreStatuses(true)
          return
        }

        nextBookmarkId = result.nextMaxBookmarkId
      }
    } catch (_error) {
      // Said above the button, which then tries again.
      setLoadMoreError(true)
    } finally {
      isLoadingRef.current = false
      setLoadingMoreStatuses(false)
    }
  }, [])

  // Every switch (and a reload of the view on screen) fetches its first page
  // afresh; only the latest request may fill the feed.
  const loadView = useCallback(async (next: string) => {
    const request = ++requestRef.current
    viewRef.current = next
    setView(next)
    syncFolderQuery(next)
    setSwitching(true)
    setSwitchError(false)
    setCurrentStatuses([])
    setUnsaved(new Map())
    setHasMoreStatuses(false)
    lastBookmarkIdRef.current = null
    try {
      const result = await getBookmarks({ folderId: toFolderParam(next) })
      if (requestRef.current !== request) return
      setCurrentStatuses(result.statuses)
      lastBookmarkIdRef.current = result.nextMaxBookmarkId
      setHasMoreStatuses(Boolean(result.nextMaxBookmarkId))
    } catch {
      if (requestRef.current === request) setSwitchError(true)
    } finally {
      if (requestRef.current === request) setSwitching(false)
    }
  }, [])

  const selectView = useCallback(
    async (next: string) => {
      // Picking the view on screen again retries it after a failed load.
      if (next !== viewRef.current || switchError) await loadView(next)
    },
    [loadView, switchError]
  )

  // The address names the view: it changes under the page (the sidebar's
  // Bookmarks link, Back, Forward), and a page the router kept mounts with
  // props older than its address. Back and Forward bring nothing from the
  // server, so the view is read again, as a pick is, and the page's own
  // folder list decides what exists (kept props can name a folder deleted
  // since). Before paint, so a kept page does not show its old view first.
  const addressSearch = useSearchParams()
  const foldersRef = useRef(folders)
  useLayoutEffect(() => {
    foldersRef.current = folders
  }, [folders])
  useLayoutEffect(() => {
    const next = readAddressFolder(foldersRef.current)
    if (next !== viewRef.current) void loadView(next)
    else syncFolderQuery(next)
  }, [addressSearch, loadView])

  const onFolderDeleted = useCallback(
    (id: string, remaining: number) => {
      // Its bookmarks are unfiled now.
      setCurrentStatuses((previousStatuses) =>
        previousStatuses.map((item) => clearBookmarkFolder(item, id))
      )
      // The folder on screen is gone, or the last one is and the folder
      // select with it (Unfiled would be a view nothing can leave).
      if (
        viewRef.current === id ||
        (remaining === 0 && viewRef.current !== ALL_BOOKMARKS)
      ) {
        void loadView(ALL_BOOKMARKS)
      }
      // Unfiled gains the folder's bookmarks, so it is read again.
      else if (viewRef.current === UNFILED_BOOKMARK_FOLDER) {
        void loadView(UNFILED_BOOKMARK_FOLDER)
      }
    },
    [loadView]
  )

  const tabs: SectionNavSelectTab<string>[] = [
    { id: ALL_BOOKMARKS, label: 'All saved posts', icon: Bookmark },
    { id: UNFILED_BOOKMARK_FOLDER, label: 'Unfiled', icon: Inbox },
    ...folders.map((folder) => ({
      id: folder.id,
      label: folder.name,
      icon: Folder
    }))
  ]
  const hasFolders = folders.length > 0
  const empty =
    view === ALL_BOOKMARKS
      ? {
          title: 'No saved posts yet',
          body: 'Save posts to find them here later.'
        }
      : view === UNFILED_BOOKMARK_FOLDER
        ? {
            title: 'No unfiled saved posts',
            body: 'Every saved post here is in a folder.'
          }
        : {
            title: 'This folder is empty',
            body: 'File a post here from its ⋯ menu.'
          }

  const { loadMoreRef, isLoadMoreVisible } = useLoadMoreOnVisible({
    enabled: hasMoreStatuses,
    onLoadMore: loadMoreStatuses
  })

  return (
    <div className="space-y-6">
      <ScrollToTopButton
        isLoadMoreVisible={hasMoreStatuses && isLoadMoreVisible}
      />
      <PageHeader
        title="Saved posts"
        description="Posts you saved from your timelines."
        actions={
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-10"
            onClick={() => setManaging(true)}
          >
            {hasFolders ? <FolderCog /> : <FolderPlus />}
            {hasFolders ? 'Manage folders' : 'New folder'}
          </Button>
        }
      />

      {hasFolders ? (
        <SectionNavSelect
          label="Saved post folders"
          tabs={tabs}
          active={tabs.some((tab) => tab.id === view) ? view : ALL_BOOKMARKS}
          onChange={(next) => void selectView(next)}
        />
      ) : null}

      <BookmarkFoldersDialog
        actorId={currentActor.id}
        open={isManaging}
        onOpenChange={setManaging}
        folders={folders}
        onDeleted={onFolderDeleted}
      />

      {switchError ? (
        <Alert
          title="Couldn't load these saved posts. Please try again."
          onRetry={() => void loadView(viewRef.current)}
        />
      ) : isSwitching ? (
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Loading saved posts
          </span>
          <PostListSkeleton />
        </div>
      ) : currentStatuses.length > 0 ? (
        <Posts
          host={host}
          currentTime={currentTime}
          statuses={currentStatuses}
          currentActor={currentActor}
          showActions
          isMediaUploadEnabled={isMediaUploadEnabled}
          postLineLimit={postLineLimit}
          onPostDeleted={onPostDeleted}
          onPostUpdated={onPostUpdated}
          onBookmarkChanged={onBookmarkChanged}
          onLikeChanged={onLikeChanged}
          onReactionsChanged={onReactionsChanged}
          renderReplacement={renderReplacement}
        />
      ) : (
        <EmptyState
          icon={view === ALL_BOOKMARKS ? Bookmark : Folder}
          titleAs="h2"
          title={empty.title}
        >
          {empty.body}
        </EmptyState>
      )}

      {hasMoreStatuses && lastBookmarkIdRef.current && (
        <LoadMoreButton
          containerRef={loadMoreRef}
          isLoading={isLoadingMoreStatuses}
          onClick={loadMoreStatuses}
          error={loadMoreError ? "Couldn't load more posts." : undefined}
        />
      )}
    </div>
  )
}
