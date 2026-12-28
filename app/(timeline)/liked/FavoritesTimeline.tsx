'use client'

import { Heart } from 'lucide-react'
import { FC, useCallback, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { getFavourites, likeStatus } from '@/lib/client'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { PageHeader } from '@/lib/components/page-header'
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
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'

const MAX_EMPTY_FAVOURITE_CONTINUATIONS = 5

interface FavoritesTimelineProps {
  host: string
  statuses: Status[]
  initialNextMaxFavouriteId?: string | null
  currentTime: number
  currentActor: ActorProfile
  isMediaUploadEnabled?: boolean
  postLineLimit?: PostLineLimit
}

export const FavoritesTimeline: FC<FavoritesTimelineProps> = ({
  host,
  statuses,
  initialNextMaxFavouriteId = null,
  currentTime,
  currentActor,
  isMediaUploadEnabled,
  postLineLimit
}) => {
  const place = { listKey: 'liked', viewerId: currentActor.id }
  const restored = useRestoredListPlace<{ hasMore: boolean }>(
    place.listKey,
    place.viewerId
  )
  // A post unliked on its own page is not a liked post any more.
  const [currentStatuses, setCurrentStatuses] = useState<Status[]>(
    () =>
      restored?.feeds.main.statuses.filter(
        (status) => getOriginalStatus(status).isActorLiked
      ) ?? statuses
  )
  const [hasMoreStatuses, setHasMoreStatuses] = useState<boolean>(
    restored?.state.hasMore ?? Boolean(initialNextMaxFavouriteId)
  )
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] =
    useState<boolean>(false)
  const isLoadingRef = useRef<boolean>(false)
  const lastFavouriteIdRef = useRef<string | null>(
    restored ? restored.feeds.main.cursor : initialNextMaxFavouriteId
  )

  const onPostDeleted = useCallback((status: Status) => {
    setCurrentStatuses((previousStatuses) =>
      removeOriginalStatus(previousStatuses, status.id)
    )
  }, [])

  const onPostUpdated = useCallback((status: Status) => {
    // Announce-aware (like onPostDeleted): also refreshes a boost row whose
    // original was the edited post. An edited status is always a note/poll.
    setCurrentStatuses((previousStatuses) =>
      updateMatchingStatus(
        previousStatuses,
        status.id,
        () => status as StatusNote | StatusPoll
      )
    )
  }, [])

  // Posts unliked on this page: each stays as a "Removed · Undo" row in its
  // place until the page is left, so a mis-tap is one tap to put right.
  const [unlikedIds, setUnlikedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )

  // Undo rows last until the page is left: a post still unliked is kept as
  // unliked, which the list leaves out on Back, unless an Undo that is still
  // running likes it again by then.
  useKeepListPlace({
    ...place,
    getContent: () => ({
      feeds: {
        main: {
          statuses: currentStatuses,
          cursor: lastFavouriteIdRef.current
        }
      },
      state: { hasMore: hasMoreStatuses }
    })
  })

  const onLikeChanged = useCallback(
    (status: StatusNote | StatusPoll, isLiked: boolean) => {
      if (!isLiked) {
        setUnlikedIds((previous) => new Set(previous).add(status.id))
        setCurrentStatuses((previousStatuses) =>
          updateMatchingStatus(previousStatuses, status.id, (target) => ({
            ...target,
            isActorLiked: false,
            totalLikes: Math.max(0, target.totalLikes - 1)
          }))
        )
      } else {
        setCurrentStatuses((previousStatuses) =>
          updateMatchingStatus(previousStatuses, status.id, (target) => ({
            ...target,
            isActorLiked: isLiked,
            totalLikes: target.totalLikes + 1
          }))
        )
      }
    },
    []
  )

  const undoUnlike = useCallback(async (statusId: string) => {
    if (!(await likeStatus({ statusId }))) {
      throw new Error('Could not like the post again')
    }
    updateListPlaces(statusId, (target) => ({
      ...target,
      isActorLiked: true,
      totalLikes: target.totalLikes + Number(!target.isActorLiked)
    }))
    // Rendered at once, so the restored post is in place when the Undo row
    // moves focus to its heart.
    flushSync(() => {
      setCurrentStatuses((previousStatuses) =>
        updateMatchingStatus(previousStatuses, statusId, (target) => ({
          ...target,
          isActorLiked: true,
          totalLikes: target.totalLikes + Number(!target.isActorLiked)
        }))
      )
      setUnlikedIds((previous) => {
        const next = new Set(previous)
        next.delete(statusId)
        return next
      })
    })
  }, [])

  const renderReplacement = useCallback(
    (status: Status) => {
      const statusId = getOriginalStatus(status).id
      if (!unlikedIds.has(statusId)) return null
      return (
        <RemovedPostRow
          rowStatusId={status.id}
          restoreFocusTo="like"
          message="Removed from liked posts."
          failureMessage="Couldn’t like it again."
          onUndo={() => undoUnlike(statusId)}
        />
      )
    },
    [unlikedIds, undoUnlike]
  )

  const onBookmarkChanged = useCallback(
    (
      status: StatusNote | StatusPoll,
      isBookmarked: boolean,
      folderId?: string | null
    ) => {
      setCurrentStatuses((previousStatuses) =>
        updateMatchingStatus(previousStatuses, status.id, (target) =>
          withBookmarkChange(target, isBookmarked, folderId)
        )
      )
    },
    []
  )

  // Keep this page's copy in step with a reaction the viewer just added, so a
  // later edit (which replaces the status object) doesn't re-render the reaction
  // row from a stale `reactions` prop and drop the chip.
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
    let nextFavouriteId = lastFavouriteIdRef.current
    if (isLoadingRef.current || !nextFavouriteId) return

    isLoadingRef.current = true
    setLoadingMoreStatuses(true)
    setLoadMoreError(false)
    try {
      let emptyContinuations = 0

      while (nextFavouriteId) {
        const result = await getFavourites({
          maxFavouriteId: nextFavouriteId
        })

        lastFavouriteIdRef.current = result.nextMaxFavouriteId

        if (result.statuses.length > 0) {
          setHasMoreStatuses(Boolean(result.nextMaxFavouriteId))
          setCurrentStatuses((previousStatuses) => [
            ...previousStatuses,
            ...result.statuses
          ])
          return
        }

        if (!result.nextMaxFavouriteId) {
          setHasMoreStatuses(false)
          return
        }

        emptyContinuations++
        if (emptyContinuations >= MAX_EMPTY_FAVOURITE_CONTINUATIONS) {
          setHasMoreStatuses(true)
          return
        }

        nextFavouriteId = result.nextMaxFavouriteId
      }
    } catch (_error) {
      // Said above the button, which then tries again.
      setLoadMoreError(true)
    } finally {
      isLoadingRef.current = false
      setLoadingMoreStatuses(false)
    }
  }, [])

  const { loadMoreRef, isLoadMoreVisible } = useLoadMoreOnVisible({
    enabled: hasMoreStatuses,
    onLoadMore: loadMoreStatuses
  })

  return (
    <div className="space-y-6">
      <ScrollToTopButton
        isLoadMoreVisible={hasMoreStatuses && isLoadMoreVisible}
      />
      <PageHeader title="Liked posts" description="Posts you have liked." />

      {currentStatuses.length > 0 ? (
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
          onLikeChanged={onLikeChanged}
          onBookmarkChanged={onBookmarkChanged}
          onReactionsChanged={onReactionsChanged}
          renderReplacement={renderReplacement}
        />
      ) : (
        <EmptyState icon={Heart} titleAs="h2" title="No liked posts yet">
          Posts you like will appear here.
        </EmptyState>
      )}

      {hasMoreStatuses && (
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
