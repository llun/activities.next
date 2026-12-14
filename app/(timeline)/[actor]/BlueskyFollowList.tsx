'use client'

import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { getBlueskyFollowListPage } from '@/lib/client/accounts'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import type { ActorProfile } from '@/lib/types/domain/actor'

import type { FollowListProps } from './FollowList'
import { FollowListView } from './FollowListView'

// How many pages in a row with no account this server can show the list
// fetches by itself before it stops and leaves the next one to Load more.
export const MAX_AUTO_EMPTY_PAGES = 3

// A live Bluesky followers or following list (FollowList loads it as its own
// chunk): the first page from the server, later ones appended with Load more.
export const BlueskyFollowList: FC<
  Required<Pick<FollowListProps, 'loadMore'>> &
    Omit<FollowListProps, 'loadMore'>
> = ({
  users: initialUsers,
  isLoggedIn,
  currentActorId,
  blockedActorIds = [],
  emptyMessage = 'No accounts yet',
  emptyHint,
  loadMore
}) => {
  const [loadedUsers, setLoadedUsers] = useState<ActorProfile[]>([])
  const [loadedBlockedIds, setLoadedBlockedIds] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState(loadMore.nextMaxId)
  const [isLoading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [autoPages, setAutoPages] = useState(0)
  // Guards the fetch itself, so an effect run twice cannot ask twice.
  const inFlight = useRef(false)
  const users = useMemo(() => {
    const seen = new Set(initialUsers.map((user) => user.id))
    return [
      ...initialUsers,
      ...loadedUsers.filter((user) => !seen.has(user.id))
    ]
  }, [initialUsers, loadedUsers])
  const blockedActorIdSet = useMemo(
    () => new Set([...blockedActorIds, ...loadedBlockedIds]),
    [blockedActorIds, loadedBlockedIds]
  )

  const handleLoadMore = useCallback(async () => {
    if (!nextMaxId || inFlight.current) return
    inFlight.current = true
    setLoading(true)
    setLoadError(null)
    try {
      const page = await getBlueskyFollowListPage({
        accountId: loadMore.accountId,
        direction: loadMore.direction,
        maxId: nextMaxId
      })
      setLoadedUsers((previous) => [...previous, ...page.accounts])
      setLoadedBlockedIds((previous) => [...previous, ...page.blockedActorIds])
      setNextMaxId(page.nextMaxId === nextMaxId ? null : page.nextMaxId)
    } catch (error) {
      setLoadError(
        error instanceof Error && error.message
          ? error.message
          : "Bluesky isn't answering right now"
      )
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }, [loadMore.accountId, loadMore.direction, nextMaxId])

  // A page can hold no account this server can show while more follow: the
  // list fetches the next one by itself (a few times at most) rather than
  // show an empty page with a button under it.
  const isEmptyPage = users.length === 0 && Boolean(nextMaxId)
  const isAutoLoading =
    isEmptyPage && !loadError && (isLoading || autoPages < MAX_AUTO_EMPTY_PAGES)
  useEffect(() => {
    if (!isAutoLoading || isLoading || autoPages >= MAX_AUTO_EMPTY_PAGES) return
    if (inFlight.current) return
    setAutoPages((count) => count + 1)
    void handleLoadMore()
  }, [autoPages, handleLoadMore, isAutoLoading, isLoading])

  // Past those pages the list is still not empty: this page just had no one.
  const list = (
    <FollowListView
      users={users}
      isLoggedIn={isLoggedIn}
      currentActorId={currentActorId}
      blockedActorIdSet={blockedActorIdSet}
      emptyMessage={
        isAutoLoading
          ? 'Loading accounts…'
          : nextMaxId
            ? 'Nothing to show on this page'
            : emptyMessage
      }
      emptyHint={
        isAutoLoading
          ? undefined
          : nextMaxId
            ? 'Load more to see the next page.'
            : emptyHint
      }
    />
  )
  if (!nextMaxId) return list
  return (
    <div className="space-y-4">
      {list}
      {/* A failed page says so above the button, which is also the retry. */}
      <LoadMoreButton
        isLoading={isLoading}
        onClick={handleLoadMore}
        containerClassName=""
        error={loadError ?? undefined}
      />
    </div>
  )
}
