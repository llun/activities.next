'use client'

import { Hash } from 'lucide-react'
import { FC, useCallback, useRef, useState } from 'react'

import { getHashtagTimeline, setHashtagFollowed } from '@/lib/client'
import { useMobileNavigation } from '@/lib/components/layout/mobile-navigation-context'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { PageHeader } from '@/lib/components/page-header'
import { Posts } from '@/lib/components/posts/posts'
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
import { RssLink } from '@/lib/components/rss-link'
import { ScrollToTopButton } from '@/lib/components/scroll-to-top-button'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'

interface HashtagTimelineProps {
  tag: string
  /** The hashtag's RSS feed. */
  feedUrl: string
  host: string
  statuses: Status[]
  nextMaxStatusId?: string | null
  postCount: number
  currentTime: number
  currentActor?: ActorProfile
  isMediaUploadEnabled?: boolean
  postLineLimit?: PostLineLimit
  /**
   * Whether the signed-in viewer follows the hashtag (its posts then reach
   * their Home). Absent signed out, where there is no Follow.
   */
  isFollowing?: boolean
}

export const HashtagTimeline: FC<HashtagTimelineProps> = ({
  tag,
  feedUrl,
  host,
  statuses,
  nextMaxStatusId,
  postCount,
  currentTime,
  currentActor,
  isMediaUploadEnabled,
  postLineLimit,
  isFollowing = false
}) => {
  const nav = useMobileNavigation()
  const [followed, setFollowed] = useState(isFollowing)
  const [isFollowPending, setFollowPending] = useState(false)
  const [followError, setFollowError] = useState<string | null>(null)
  // The button shows the new state at once and puts itself back, saying so,
  // when the server does not take it.
  const toggleFollow = async () => {
    if (isFollowPending) return
    const next = !followed
    setFollowed(next)
    setFollowPending(true)
    setFollowError(null)
    const ok = await setHashtagFollowed(tag, next)
    setFollowPending(false)
    if (!ok) {
      setFollowed(!next)
      setFollowError(
        next ? `Couldn't follow #${tag}.` : `Couldn't unfollow #${tag}.`
      )
    }
  }
  const place = {
    listKey: `tag:${tag}`,
    viewerId: currentActor?.id ?? null
  }
  const restored = useRestoredListPlace<{ hasMore: boolean }>(
    place.listKey,
    place.viewerId
  )
  const [currentStatuses, setCurrentStatuses] = useState<Status[]>(
    restored?.feeds.main.statuses ?? statuses
  )
  const [hasMoreStatuses, setHasMoreStatuses] = useState<boolean>(
    restored?.state.hasMore ?? (statuses.length > 0 || Boolean(nextMaxStatusId))
  )
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] =
    useState<boolean>(false)
  const isLoadingRef = useRef<boolean>(false)
  const lastStatusIdRef = useRef<string | null>(
    restored
      ? restored.feeds.main.cursor
      : nextMaxStatusId ||
          (statuses.length > 0 ? statuses[statuses.length - 1].id : null)
  )
  useKeepListPlace({
    ...place,
    getContent: () => ({
      feeds: {
        main: { statuses: currentStatuses, cursor: lastStatusIdRef.current }
      },
      state: { hasMore: hasMoreStatuses }
    })
  })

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
    const lastStatusId = lastStatusIdRef.current
    if (isLoadingRef.current || !lastStatusId) return

    isLoadingRef.current = true
    setLoadingMoreStatuses(true)
    setLoadMoreError(false)
    try {
      const result = await getHashtagTimeline({
        tag,
        maxStatusId: lastStatusId
      })
      if (result.statuses.length === 0) {
        if (result.nextMaxStatusId) {
          lastStatusIdRef.current = result.nextMaxStatusId
          return
        }
        setHasMoreStatuses(false)
        return
      }
      lastStatusIdRef.current =
        result.nextMaxStatusId || result.statuses[result.statuses.length - 1].id
      setCurrentStatuses((prev) => [...prev, ...result.statuses])
    } catch (_error) {
      // Said above the button, which then tries again.
      setLoadMoreError(true)
    } finally {
      isLoadingRef.current = false
      setLoadingMoreStatuses(false)
    }
  }, [tag])

  const { loadMoreRef, isLoadMoreVisible } = useLoadMoreOnVisible({
    onLoadMore: loadMoreStatuses
  })

  const postCountLabel = `${postCount} ${postCount === 1 ? 'post' : 'posts'}`

  return (
    <div className="flex flex-col gap-6">
      <ScrollToTopButton
        isLoadMoreVisible={hasMoreStatuses && isLoadMoreVisible}
      />
      {nav ? (
        <>
          {/* Signed in: `PageHeader` is the heading, so from `md` up it has the
              same sticky 79px chrome as every other page. Below `md` it
              renders the compact bar ("#tag") and its own box steps aside
              (`max-md:hidden`) for the plain count below, which keeps the
              spacing this page had under the bar. */}
          <PageHeader
            title={`#${tag}`}
            description={postCountLabel}
            className="max-md:hidden"
            actionsInMobileBar
            actions={
              <div className="flex items-center gap-2">
                {currentActor ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={followed ? 'outline' : 'default'}
                    aria-label={`${followed ? 'Unfollow' : 'Follow'} #${tag}`}
                    aria-busy={isFollowPending || undefined}
                    onClick={toggleFollow}
                  >
                    {followed ? 'Unfollow' : 'Follow'}
                  </Button>
                ) : null}
                <RssLink href={feedUrl} size="icon-sm" />
              </div>
            }
          />
          <p className="text-sm text-muted-foreground md:hidden">
            {postCountLabel}
          </p>
          {followError ? (
            <Alert title={followError} onRetry={toggleFollow}>
              Check your connection and try again.
            </Alert>
          ) : null}
        </>
      ) : (
        // Logged out: no navigation provider, so no compact bar and no sticky
        // chrome; the heading sits in `PublicShell`'s column at every width.
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Hash className="size-5 shrink-0 text-muted-foreground" />
              <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight">
                {tag}
              </h1>
            </div>
            <p className="text-sm text-muted-foreground">{postCountLabel}</p>
          </div>
          <RssLink href={feedUrl} />
        </div>
      )}

      {currentStatuses.length > 0 ? (
        <Posts
          host={host}
          currentTime={currentTime}
          statuses={currentStatuses}
          prioritizeFirstMedia
          currentActor={currentActor}
          showActions={Boolean(currentActor)}
          showReadOnlyStats={!currentActor}
          isMediaUploadEnabled={isMediaUploadEnabled}
          postLineLimit={postLineLimit}
          onPostDeleted={onPostDeleted}
          onPostUpdated={onPostUpdated}
          onLikeChanged={onLikeChanged}
          onBookmarkChanged={onBookmarkChanged}
          onReactionsChanged={onReactionsChanged}
        />
      ) : (
        <EmptyState icon={Hash} titleAs="h2" title={`No posts with #${tag}`}>
          Be the first to post with this hashtag.
        </EmptyState>
      )}

      {hasMoreStatuses && lastStatusIdRef.current && (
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
