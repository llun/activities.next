'use client'

import {
  Ban,
  ListPlus,
  MoreHorizontal,
  Repeat2,
  Rss,
  TriangleAlert,
  VolumeX
} from 'lucide-react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { FC, useId, useRef, useState } from 'react'

import { unmute, updateFollowPreferences } from '@/lib/client'
import {
  BlockDialog,
  MuteDialog
} from '@/lib/components/posts/actions/post-menu-dialogs'
import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

// Loaded the first time someone reports, as on a post's menu.
const ReportDialog = dynamic(
  () =>
    import('@/lib/components/posts/actions/report-dialog').then(
      (module) => module.ReportDialog
    ),
  { ssr: false }
)

// Loaded the first time someone opens it: most visits never do.
const AddToFeedDialog = dynamic(
  () => import('./AddToFeedDialog').then((module) => module.AddToFeedDialog),
  { ssr: false }
)

interface Props {
  targetActorId: string
  /** The profile's name, in every item and in the dialogs' titles. */
  targetName: string
  relationship: MastodonRelationship
  /** The profile's RSS feed, when it has one. */
  feedUrl?: string | null
  /** Its fitness activities as a feed, when it shows any to everyone. */
  fitnessFeedUrl?: string | null
  /** Hide/Show reposts: only for a follow this server keeps the setting of. */
  canHideReposts: boolean
  /** Add to custom feed: only for an account whose new posts reach one. */
  canAddToFeed: boolean
  /** The account's own server, when another one: the report offers a copy. */
  reportForwardDomain?: string
  /** The signed-in actor: says what of a Bluesky account's dialogs reaches Bluesky. */
  viewerActorId?: string
  /** A Bluesky account's handle, named in those lines. */
  blueskyHandle?: string
  onChange: (relationship: MastodonRelationship) => void
  onError: (message: string | null) => void
  onReported: (sent: { forwarded: boolean; toBluesky: boolean }) => void
  onFeedsSaved: () => void
}

type ActiveDialog = 'feeds' | 'mute' | 'block' | 'report' | null

// The ⋯ beside Follow on someone else's profile: what you can do about the
// account beyond following it. Hide/Show reposts, Add to custom feed and the
// RSS feeds first, then Mute and Block, then Report in red. Mute, Block and
// Report open the dialogs a post's menu uses, so each reads the same wherever it
// starts.
export const ProfileMoreMenu: FC<Props> = ({
  targetActorId,
  targetName,
  relationship,
  feedUrl,
  fitnessFeedUrl,
  canHideReposts,
  canAddToFeed,
  reportForwardDomain,
  viewerActorId,
  blueskyHandle,
  onChange,
  onError,
  onReported,
  onFeedsSaved
}) => {
  const router = useRouter()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [dialog, setDialog] = useState<ActiveDialog>(null)
  // Mounted from the first report on, so it can animate closed.
  const [reportMounted, setReportMounted] = useState(false)
  const [feedsMounted, setFeedsMounted] = useState(false)
  const [saving, setSaving] = useState(false)
  const hintId = useId()

  const showingReposts = relationship.showing_reblogs !== false
  const blocked = relationship.blocking

  const toggleReposts = async () => {
    if (saving) return
    setSaving(true)
    onError(null)
    try {
      onChange(
        await updateFollowPreferences({
          targetActorId,
          reblogs: !showingReposts
        })
      )
      // Home reads the setting, so a visible Home is stale now.
      router.refresh()
    } catch {
      onError(
        showingReposts
          ? 'Could not hide reposts. Please try again.'
          : 'Could not show reposts. Please try again.'
      )
    } finally {
      setSaving(false)
    }
  }

  const onUnmute = async () => {
    onError(null)
    try {
      const next = await unmute({ targetActorId })
      if (!next || next.muting) {
        onError('Failed to unmute account. Please try again.')
        return
      }
      onChange(next)
      router.refresh()
    } catch {
      onError('Failed to unmute account. Please try again.')
    }
  }

  const showReposts = canHideReposts && relationship.following && !blocked
  const showAddToFeed = canAddToFeed && !blocked
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="outline"
            size="icon"
            className="shrink-0"
            aria-label={`More options for ${targetName}`}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64 max-w-[90vw]">
          {showReposts ? (
            <DropdownMenuItem
              disabled={saving}
              onSelect={() => void toggleReposts()}
              className="items-start"
              aria-describedby={showingReposts ? hintId : undefined}
            >
              <Repeat2 className="mt-0.5 size-4" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {showingReposts ? 'Hide' : 'Show'} reposts from {targetName}
                </span>
                {showingReposts ? (
                  <span
                    id={hintId}
                    className="block text-xs text-muted-foreground"
                  >
                    Posts {targetName} writes still show in Timeline
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
          ) : null}
          {showAddToFeed ? (
            <DropdownMenuItem
              onSelect={() => {
                setFeedsMounted(true)
                setDialog('feeds')
              }}
            >
              <ListPlus className="size-4" />
              Add to custom feed
            </DropdownMenuItem>
          ) : null}
          {feedUrl ? (
            <DropdownMenuItem asChild>
              <a href={feedUrl} type="application/rss+xml">
                <Rss className="size-4" />
                RSS feed
              </a>
            </DropdownMenuItem>
          ) : null}
          {fitnessFeedUrl ? (
            <DropdownMenuItem asChild>
              <a href={fitnessFeedUrl} type="application/rss+xml">
                <Rss className="size-4" />
                Fitness RSS feed
              </a>
            </DropdownMenuItem>
          ) : null}
          {showReposts || showAddToFeed || feedUrl || fitnessFeedUrl ? (
            <DropdownMenuSeparator />
          ) : null}
          {blocked ? null : relationship.muting ? (
            <DropdownMenuItem onSelect={() => void onUnmute()}>
              <VolumeX className="size-4" />
              <span className="min-w-0 truncate">Unmute {targetName}</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => setDialog('mute')}>
              <VolumeX className="size-4" />
              <span className="min-w-0 truncate">Mute {targetName}</span>
            </DropdownMenuItem>
          )}
          {blocked ? null : (
            <DropdownMenuItem onSelect={() => setDialog('block')}>
              <Ban className="size-4" />
              <span className="min-w-0 truncate">Block {targetName}</span>
            </DropdownMenuItem>
          )}
          {blocked ? null : <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setReportMounted(true)
              setDialog('report')
            }}
          >
            <TriangleAlert className="size-4" />
            <span className="min-w-0 truncate">Report {targetName}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {feedsMounted ? (
        <AddToFeedDialog
          open={dialog === 'feeds'}
          onOpenChange={(open) => setDialog(open ? 'feeds' : null)}
          accountId={relationship.id}
          actorName={targetName}
          followState={
            relationship.following
              ? 'following'
              : relationship.requested
                ? 'requested'
                : 'none'
          }
          onSaved={onFeedsSaved}
          returnFocusRef={triggerRef}
        />
      ) : null}
      <MuteDialog
        open={dialog === 'mute'}
        onOpenChange={(open) => setDialog(open ? 'mute' : null)}
        actorName={targetName}
        targetActorId={targetActorId}
        onMuted={onChange}
        returnFocusRef={triggerRef}
        viewerActorId={viewerActorId}
        targetHandle={blueskyHandle}
      />
      <BlockDialog
        open={dialog === 'block'}
        onOpenChange={(open) => setDialog(open ? 'block' : null)}
        actorName={targetName}
        targetActorId={targetActorId}
        onBlocked={onChange}
        returnFocusRef={triggerRef}
        viewerActorId={viewerActorId}
        targetHandle={blueskyHandle}
      />
      {reportMounted ? (
        <ReportDialog
          open={dialog === 'report'}
          onOpenChange={(open) => setDialog(open ? 'report' : null)}
          targetActorId={targetActorId}
          actorName={targetName}
          forwardDomain={reportForwardDomain}
          viewerActorId={viewerActorId}
          onReported={onReported}
          returnFocusRef={triggerRef}
        />
      ) : null}
    </>
  )
}
