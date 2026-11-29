'use client'

import { Users } from 'lucide-react'
import Link from 'next/link'
import { FC, useMemo, useState } from 'react'

import { getBlueskyFollowListPage } from '@/lib/client'
import {
  ActorDisplayName,
  CustomEmojiText
} from '@/lib/components/actors/ActorDisplayName'
import { FollowAction } from '@/lib/components/follow-action/follow-action'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { ActorProfile } from '@/lib/types/domain/actor'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

interface Props {
  users: ActorProfile[]
  isLoggedIn: boolean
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

export const FollowList: FC<Props> = ({
  users: initialUsers,
  isLoggedIn,
  blockedActorIds = [],
  emptyMessage = 'No accounts yet',
  emptyHint,
  loadMore
}) => {
  const [loadedUsers, setLoadedUsers] = useState<ActorProfile[]>([])
  const [loadedBlockedIds, setLoadedBlockedIds] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState(loadMore?.nextMaxId ?? null)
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
    if (!loadMore || !nextMaxId || isLoading) return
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

  // A live page can hold no account this server can show while more pages
  // follow, so the empty state keeps Load more under it.
  const list =
    users.length === 0 ? (
      // More pages follow: the list is not empty, this page just had no one.
      loadMore && nextMaxId ? (
        <EmptyState
          icon={Users}
          titleAs="h2"
          title="Nothing to show on this page"
        >
          Load more to see the next page.
        </EmptyState>
      ) : (
        <EmptyState icon={Users} titleAs="h2" title={emptyMessage}>
          {emptyHint}
        </EmptyState>
      )
    ) : (
      <FramedList>
        {users.map((user) => {
          const displayName = user.name || user.username
          const cleanName = displayName.replaceAll(/:[^\s:]{1,64}:/g, '').trim()
          const initials = (cleanName || displayName)
            .split(/\s+/)
            .map((n) => n[0])
            .filter(Boolean)
            .join('')
            .toUpperCase()
          const summary = htmlToPlainText(user.summary)

          return (
            <FramedListItem
              key={user.id}
              className="flex items-center gap-3 py-4"
            >
              <Link href={`/@${user.username}@${user.domain}`} prefetch={false}>
                <Avatar className="h-12 w-12">
                  <AvatarImage src={user.iconUrl} />
                  <AvatarFallback>{initials}</AvatarFallback>
                </Avatar>
              </Link>

              <div className="min-w-0 flex-1">
                <Link
                  href={`/@${user.username}@${user.domain}`}
                  prefetch={false}
                  className="block truncate font-semibold hover:underline"
                >
                  <ActorDisplayName name={displayName} tags={user.tags} />
                </Link>
                <div className="truncate text-sm text-muted-foreground">
                  @{user.username}@{user.domain}
                </div>
                {summary ? (
                  <div className="mt-1 line-clamp-1 text-sm text-muted-foreground">
                    <CustomEmojiText text={summary} tags={user.tags} />
                  </div>
                ) : null}
              </div>

              {!blockedActorIdSet.has(user.id) ? (
                <FollowAction targetActorId={user.id} isLoggedIn={isLoggedIn} />
              ) : null}
            </FramedListItem>
          )
        })}
      </FramedList>
    )

  if (!loadMore || !nextMaxId) return list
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
