'use client'

import { Heart } from 'lucide-react'
import Link from 'next/link'
import { FC, useEffect, useState } from 'react'

import { onLikeChanged } from '@/lib/client/likeEvents'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import { CustomEmojiText } from '@/lib/components/actors/ActorDisplayName'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { useFavouritedBy } from './useFavouritedBy'

const PREVIEW_LIMIT = 5
const DIALOG_PAGE_SIZE = 20

interface Props {
  statusId: string
  totalLikes: number
}

const getDisplayName = (account: MastodonAccount) => {
  const trimmed = account.display_name?.trim()
  if (trimmed) return trimmed
  return `@${account.acct}`
}

const getInitials = (account: MastodonAccount) => {
  const displayName = getDisplayName(account).replace(/^@/, '')
  const parts = displayName.split(/\s+/).filter(Boolean)

  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase()
  return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase()
}

export const StatusLikes: FC<Props> = ({ statusId, totalLikes }) => {
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  // The dialog's pages after the first: each one's `max_id` cursor (from the
  // route's `next` link; the route does not page by offset) and how many
  // accounts the pages before it listed.
  const [laterPages, setLaterPages] = useState<
    { maxId: string; listedBefore: number }[]
  >([])
  const currentPage = laterPages.length + 1
  const listedBefore = laterPages.at(-1)?.listedBefore ?? 0
  // The viewer's own like or unlike since the page loaded: the count and the
  // list follow it without a reload.
  const [likeChange, setLikeChange] = useState({ base: totalLikes, delta: 0 })
  const [refreshKey, setRefreshKey] = useState(0)
  const delta = likeChange.base === totalLikes ? likeChange.delta : 0

  useEffect(
    () =>
      onLikeChanged((detail) => {
        if (detail.statusId !== statusId) return
        setLikeChange((previous) => ({
          base: totalLikes,
          delta:
            (previous.base === totalLikes ? previous.delta : 0) +
            (detail.isLiked ? 1 : -1)
        }))
        setRefreshKey((key) => key + 1)
      }),
    [statusId, totalLikes]
  )

  // One more than is shown, to learn whether more can be listed: the count
  // includes likes from servers this one only heard a number from, which
  // cannot be listed.
  const {
    accounts: recentFetched,
    isLoading: isRecentLoading,
    isLoaded: isRecentLoaded,
    isError: isRecentError,
    nextMaxId: recentNextMaxId
  } = useFavouritedBy({
    statusId,
    limit: PREVIEW_LIMIT + 1,
    enabled: true,
    refreshKey
  })
  const recentLikes = recentFetched.slice(0, PREVIEW_LIMIT)
  // More than shown, or a next page: the route can list fewer than it asked
  // for (it drops likers it cannot resolve) and still link the next page.
  const hasMoreToList =
    recentFetched.length > PREVIEW_LIMIT || recentNextMaxId !== null

  const {
    accounts: dialogLikes,
    isLoading: isDialogLoading,
    isLoaded: isDialogLoaded,
    isError: isDialogError,
    nextMaxId: dialogNextMaxId
  } = useFavouritedBy({
    statusId,
    limit: DIALOG_PAGE_SIZE,
    maxId: laterPages.at(-1)?.maxId,
    enabled: isDialogOpen,
    refreshKey
  })
  const hasNextPage = !isDialogError && dialogNextMaxId !== null

  const likesCount = Math.max(totalLikes + delta, recentLikes.length)
  // Likes counted here but not listable, said only once the list has loaded:
  // before it (and in the server HTML) or after a failed load the count alone
  // says nothing about where the likes came from.
  const unlisted =
    isRecentLoaded && !isRecentLoading && !isRecentError && !hasMoreToList
      ? Math.max(0, likesCount - recentLikes.length)
      : 0
  // In the dialog, known once its last page has loaded: fewer listed in all
  // than counted.
  const dialogListed = listedBefore + dialogLikes.length
  const dialogHasUnlisted =
    isDialogLoaded &&
    !isDialogLoading &&
    !isDialogError &&
    dialogNextMaxId === null &&
    dialogListed < likesCount

  if (likesCount === 0) return null

  return (
    <>
      <div className="mt-3 border-t border-border/60 pt-3">
        <div className="flex items-center gap-2 text-sm">
          {/* Same red as the like button's liked heart (`fill-current text-like-icon`),
              in both themes: a likes count is not a destructive action. */}
          <Heart className="size-4 fill-current text-like-icon" />
          <span className="font-medium">
            {likesCount} {likesCount === 1 ? 'like' : 'likes'}
          </span>
        </div>

        {isRecentLoading ? (
          <div role="status" className="mt-2 flex gap-2">
            <span className="sr-only">Loading recent likes</span>
            <SkeletonBar className="size-8 rounded-full" />
            <SkeletonBar className="size-8 rounded-full" />
            <SkeletonBar className="size-8 rounded-full" />
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {recentLikes.map((account) => (
              <Link
                key={account.id}
                href={`/@${account.acct}`}
                prefetch={false}
                className="inline-flex items-center gap-2 rounded-sm border bg-background px-2 py-1 text-xs hover:bg-muted"
              >
                <Avatar className="size-5">
                  <AvatarImage
                    src={account.avatar}
                    alt={getDisplayName(account)}
                  />
                  <AvatarFallback>{getInitials(account)}</AvatarFallback>
                </Avatar>
                <span className="max-w-40 truncate">
                  <CustomEmojiText
                    text={getDisplayName(account)}
                    emojis={account.emojis}
                  />
                </span>
              </Link>
            ))}
            {hasMoreToList && (
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-sm"
                onClick={() => {
                  setLaterPages([])
                  setIsDialogOpen(true)
                }}
              >
                See all likes
              </Button>
            )}
          </div>
        )}
        {unlisted > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {recentLikes.length > 0
              ? `The other ${unlisted} ${unlisted === 1 ? 'like is' : 'likes are'} from other servers, so ${unlisted === 1 ? "it's" : "they're"} counted here but not listed.`
              : `${unlisted === 1 ? 'This like is' : 'These likes are'} from other servers, so ${unlisted === 1 ? "it's" : "they're"} counted here but not listed.`}
          </p>
        ) : null}
      </div>

      <Dialog
        open={isDialogOpen}
        onOpenChange={(open) => {
          setIsDialogOpen(open)
          if (!open) {
            setLaterPages([])
          }
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>People who liked this post</DialogTitle>
            <DialogDescription>
              {likesCount} {likesCount === 1 ? 'like' : 'likes'}.
              {dialogHasUnlisted
                ? ' Likes from other servers are counted but not listed.'
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[55vh] overflow-y-auto rounded-md border">
            {isDialogLoading ? (
              <div role="status" className="space-y-3 p-4">
                <span className="sr-only">Loading likes</span>
                <SkeletonBar className="h-8 w-full" />
                <SkeletonBar className="h-8 w-full" />
                <SkeletonBar className="h-8 w-full" />
              </div>
            ) : dialogLikes.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No likes found on this page.
              </p>
            ) : (
              <div className="divide-y">
                {dialogLikes.map((account) => (
                  <Link
                    key={account.id}
                    href={`/@${account.acct}`}
                    prefetch={false}
                    className="flex items-center gap-3 p-4 hover:bg-muted/50"
                  >
                    <Avatar className="size-10">
                      <AvatarImage
                        src={account.avatar}
                        alt={getDisplayName(account)}
                      />
                      <AvatarFallback>{getInitials(account)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        <CustomEmojiText
                          text={getDisplayName(account)}
                          emojis={account.emojis}
                        />
                      </p>
                      <AccountHandle
                        handle={account.acct}
                        className="text-xs"
                      />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>

          {currentPage > 1 || hasNextPage ? (
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={currentPage <= 1 || isDialogLoading}
                onClick={() => setLaterPages((pages) => pages.slice(0, -1))}
              >
                Previous
              </Button>
              <p className="text-sm text-muted-foreground">
                Page {currentPage}
              </p>
              {hasNextPage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isDialogLoading}
                  onClick={() => {
                    if (!dialogNextMaxId) return
                    setLaterPages((pages) => [
                      ...pages,
                      { maxId: dialogNextMaxId, listedBefore: dialogListed }
                    ])
                  }}
                >
                  Next
                </Button>
              ) : (
                <span aria-hidden="true" className="w-16" />
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
