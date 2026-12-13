'use client'

import dynamic from 'next/dynamic'
import { FC, useMemo } from 'react'

import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import type { ActorProfile } from '@/lib/types/domain/actor'

import { FollowListView } from './FollowListView'

// A live Bluesky list pages with Load more: that list, its fetch and its
// states load as their own chunk, so no other list's first-load JS carries
// them. Server-rendered like any list (it is the page's content).
const BlueskyFollowList = dynamic(() =>
  import('./BlueskyFollowList').then((module) => module.BlueskyFollowList)
)

export interface FollowListProps {
  users: ActorProfile[]
  isLoggedIn: boolean
  /** The viewer: their own row offers no Follow. */
  currentActorId?: string
  blockedActorIds?: string[]
  emptyMessage?: string
  /** Muted copy under the empty message, saying how the list fills up. */
  emptyHint?: string
  /**
   * A live Bluesky list: its next page, read through the API with Load more.
   * Absent for a list that is shown whole.
   */
  loadMore?: {
    accountId: string
    direction: 'followers' | 'following'
    nextMaxId: string | null
  }
}

export const FollowList: FC<FollowListProps> = ({
  users,
  isLoggedIn,
  currentActorId,
  blockedActorIds = [],
  emptyMessage = 'No accounts yet',
  emptyHint,
  loadMore
}) => {
  const blockedActorIdSet = useMemo(
    () => new Set(blockedActorIds),
    [blockedActorIds]
  )
  if (loadMore) {
    return (
      <LazyChunkBoundary>
        <BlueskyFollowList
          users={users}
          isLoggedIn={isLoggedIn}
          currentActorId={currentActorId}
          blockedActorIds={blockedActorIds}
          emptyMessage={emptyMessage}
          emptyHint={emptyHint}
          loadMore={loadMore}
        />
      </LazyChunkBoundary>
    )
  }
  return (
    <FollowListView
      users={users}
      isLoggedIn={isLoggedIn}
      currentActorId={currentActorId}
      blockedActorIdSet={blockedActorIdSet}
      emptyMessage={emptyMessage}
      emptyHint={emptyHint}
    />
  )
}
