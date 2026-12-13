import { Users } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import {
  ActorDisplayName,
  CustomEmojiText
} from '@/lib/components/actors/ActorDisplayName'
import { FollowAction } from '@/lib/components/follow-action/follow-action'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

interface Props {
  users: ActorProfile[]
  isLoggedIn: boolean
  /** The viewer: their own row offers no Follow. */
  currentActorId?: string
  blockedActorIdSet: ReadonlySet<string>
  emptyMessage: string
  emptyHint?: string
}

// The rows of a followers or following list, or its empty state; shared by
// FollowList and the live Bluesky list (BlueskyFollowList).
export const FollowListView: FC<Props> = ({
  users,
  isLoggedIn,
  currentActorId,
  blockedActorIdSet,
  emptyMessage,
  emptyHint
}) =>
  users.length === 0 ? (
    <EmptyState icon={Users} titleAs="h2" title={emptyMessage}>
      {emptyHint}
    </EmptyState>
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
              <AccountHandle
                handle={`${user.username}@${user.domain}`}
                className="text-sm"
              />
              {summary ? (
                <div className="mt-1 line-clamp-1 text-sm text-muted-foreground">
                  <CustomEmojiText text={summary} tags={user.tags} />
                </div>
              ) : null}
            </div>

            {!blockedActorIdSet.has(user.id) && user.id !== currentActorId ? (
              <FollowAction targetActorId={user.id} isLoggedIn={isLoggedIn} />
            ) : null}
          </FramedListItem>
        )
      })}
    </FramedList>
  )
