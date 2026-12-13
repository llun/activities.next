'use client'

import { FC, useMemo, useState } from 'react'

import { getBlueskyFollowListPage } from '@/lib/client/accounts'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import type { ActorProfile } from '@/lib/types/domain/actor'

import type { FollowListProps } from './FollowList'
import { FollowListView } from './FollowListView'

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

  const handleLoadMore = async () => {
    if (!nextMaxId || isLoading) return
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
      setLoading(false)
    }
  }

  // A page can hold no account this server can show while more follow: then
  // the list is not empty, this page just had no one.
  const list = (
    <FollowListView
      users={users}
      isLoggedIn={isLoggedIn}
      currentActorId={currentActorId}
      blockedActorIdSet={blockedActorIdSet}
      emptyMessage={nextMaxId ? 'Nothing to show on this page' : emptyMessage}
      emptyHint={nextMaxId ? 'Load more to see the next page.' : emptyHint}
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
