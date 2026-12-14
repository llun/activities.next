'use client'

import Link from 'next/link'
import { useMemo } from 'react'

import type { FollowStatusType } from '@/lib/client'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import { CustomEmojiText } from '@/lib/components/actors/ActorDisplayName'
import { FollowAction } from '@/lib/components/follow-action/follow-action'
import { FramedListItem } from '@/lib/components/surface/FramedList'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'
import { isBlockedRelationship } from '@/lib/utils/isBlockedRelationship'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

const getAccountUsername = (account: MastodonAccount) =>
  account.username || account.acct?.split('@')[0] || 'unknown'

const getAccountLabel = (account: MastodonAccount) =>
  account.display_name || account.username || account.acct || 'Unknown profile'

const getAccountHandle = (account: MastodonAccount, host: string) => {
  const username = getAccountUsername(account)
  const acct = account.acct || username
  return acct.includes('@') ? `@${acct}` : `@${username}@${host}`
}

const getAccountInitial = (account: MastodonAccount) => {
  const name = account.display_name || account.username || account.acct || ''
  const trimmed = name.trim()
  return Array.from(trimmed)[0]?.toUpperCase() ?? '?'
}

// The whole row is the link to the profile; its Follow sits beside it.
export const ROW_LINK_CLASS =
  'flex min-w-0 gap-3 px-4 py-3 outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50'

// A profile row for a FramedList: avatar, name and handle, the bio's first
// lines, and Follow once the viewer's relationship is known. Search's Profiles
// and Explore's People list it.
export const AccountRow = ({
  account,
  host,
  relationship,
  onFollowChange
}: {
  account: MastodonAccount
  host: string
  /**
   * The viewer's relationship, once loaded: undefined while it loads or when
   * it could not be read (no button), 'self' for the viewer's own row (never
   * a button).
   */
  relationship?: MastodonRelationship | 'self'
  /** A follow or unfollow here, so the row shows it again after a remount. */
  onFollowChange?: (accountId: string, status: FollowStatusType) => void
}) => {
  const handle = getAccountHandle(account, host)
  const label = getAccountLabel(account)
  const note = useMemo(
    () => htmlToPlainText(account.note ?? '').trim(),
    [account.note]
  )

  // The row's link and its Follow are siblings: a button is never inside a
  // link.
  return (
    <FramedListItem className="flex items-center gap-2 p-0 pr-4">
      <Link
        href={`/${handle}`}
        prefetch={false}
        className={cn(ROW_LINK_CLASS, 'min-w-0 flex-1 items-start')}
      >
        <Avatar className="size-11 shrink-0">
          {account.avatar && <AvatarImage src={account.avatar} />}
          <AvatarFallback>{getAccountInitial(account)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <p className="truncate text-sm font-medium">
              <CustomEmojiText text={label} emojis={account.emojis} />
            </p>
            <AccountHandle handle={handle} className="text-xs" />
          </div>
          {note && (
            <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
              <CustomEmojiText text={note} emojis={account.emojis} />
            </p>
          )}
        </div>
      </Link>
      {relationship !== undefined &&
      relationship !== 'self' &&
      !isBlockedRelationship(relationship) ? (
        <FollowAction
          targetActorId={account.id}
          isLoggedIn
          initialRelationship={relationship}
          size="sm"
          onChange={(status) => onFollowChange?.(account.id, status)}
        />
      ) : null}
    </FramedListItem>
  )
}
