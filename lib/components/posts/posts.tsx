'use client'

import { FC, Fragment, ReactNode, useCallback, useMemo, useState } from 'react'

import { getAlbumsOwnerId } from '@/lib/components/gallery/mediaAlbumsUi'
import { OwnPostMediasModal } from '@/lib/components/medias-modal/own-post-medias-modal'
import { useOpenStatusPath } from '@/lib/components/posts/useOpenStatusPath'
import { useIsPostHidden } from '@/lib/components/preferences/usePostModeration'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import type { Tag } from '@/lib/types/domain/tag'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { cn } from '@/lib/utils'
import { getStatusDetailPathClient } from '@/lib/utils/getStatusDetailPathClient'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { getPrioritizedAttachment } from './attachments'
import { MOBILE_FEED_SURFACE_CLASS, POST_LIST_FRAME_CLASS } from './feedLayout'
import { PostListItem } from './post-list-item'
import { useInlineComposer } from './useInlineComposer'

interface Props {
  host: string
  className?: string
  currentActor?: ActorProfile
  showActions?: boolean
  /**
   * Render non-interactive engagement counts (reply/boost/like) under each post
   * instead of action buttons. For read-only previews like the logged-out
   * landing feed. Ignored when `showActions` is on.
   */
  showReadOnlyStats?: boolean
  currentTime: number
  statuses: Status[]
  /** Every row is a pinned post: each gets the Pinned line. */
  isPinned?: boolean
  /**
   * The list's first picture is the page's likely largest contentful paint:
   * reveal it without the hydration fade (and load it eagerly only where it
   * would otherwise be lazy). Off by default, because most pages put
   * something else (a cover image, filters, a header) above the list; only the
   * surface whose list is the first visible content opts in.
   */
  prioritizeFirstMedia?: boolean
  isMediaUploadEnabled?: boolean
  postLineLimit?: PostLineLimit
  /**
   * A reply or quote composed inline produced a new status. Surfaces that own
   * this feed can prepend it (e.g. the home timeline); others may ignore it.
   * The shared composer closes itself either way, so this is data-sync only.
   */
  onStatusCreated?: (status: Status) => void
  /** An inline edit updated a status already present in this feed. */
  onPostUpdated?: (status: Status) => void
  onPostDeleted?: (status: Status) => void
  onBookmarkChanged?: (
    status: StatusNote | StatusPoll,
    isBookmarked: boolean,
    folderId?: string | null
  ) => void
  onLikeChanged?: (status: StatusNote | StatusPoll, isLiked: boolean) => void
  onReactionsChanged?: (
    status: StatusNote | StatusPoll,
    reactions: StatusReaction[]
  ) => void
  /**
   * A row to draw in a post's place, or null for the post itself: Liked and
   * Saved posts put "Removed · Undo" where a post they no longer hold was.
   */
  renderReplacement?: (status: Status) => ReactNode
}

// Rows past this are below the fold on any viewport, so they never get the
// first-visible-media priority.
export const PRIORITY_ROW_WINDOW = 3

/**
 * Whether a post shows an ordinary image outright, so its first picture may be
 * prioritized. Content warning posts keep their media collapsed, so they are
 * not.
 */
export const showsPrioritizableMedia = (status: Status) => {
  const actual = getActualStatus(status)
  return (
    actual.type === StatusType.enum.Note &&
    !actual.summary?.trim() &&
    getPrioritizedAttachment(actual.attachments) !== undefined
  )
}

/**
 * The row whose first picture is prioritized: revealed without the hydration
 * fade, and eager only where it would otherwise be lazy. It is the first of
 * the list's first rows whose post shows an ordinary image outright
 * (`showsPrioritizableMedia`). `TimelineFeed` makes the same pick over its
 * rendered rows.
 */
export const getPrioritizedRowIndex = (statuses: Status[]) =>
  statuses.slice(0, PRIORITY_ROW_WINDOW).findIndex(showsPrioritizableMedia)

export const Posts: FC<Props> = ({
  host,
  className,
  currentActor,
  showActions = false,
  showReadOnlyStats = false,
  currentTime,
  statuses: listStatuses,
  isPinned,
  prioritizeFirstMedia = false,
  isMediaUploadEnabled,
  postLineLimit,
  onStatusCreated,
  onPostUpdated,
  onPostDeleted,
  onBookmarkChanged,
  onLikeChanged,
  onReactionsChanged,
  renderReplacement
}) => {
  const openStatusPath = useOpenStatusPath()
  // Posts this viewer's label settings hide are left out.
  const isPostHidden = useIsPostHidden()
  const statuses = useMemo(
    () => listStatuses.filter((status) => !isPostHidden(status)),
    [listStatuses, isPostHidden]
  )
  const [modalMedias, setModalMedias] = useState<{
    medias: Attachment[]
    tags?: Tag[]
    initialSelection: number
    /** The viewer's actor id when the post is their own (the albums pill). */
    albumsOwnerId: string | null
  } | null>(null)
  // Reply/quote/edit share one inline composer owned here, so every surface
  // that renders <Posts> offers the identical action set without re-wiring it.
  const composer = useInlineComposer(Boolean(currentActor) && showActions)

  // Stable so memoized rows don't re-render when this list's state changes.
  const openStatus = useCallback(
    (status: Status) => {
      void (async () => {
        const detailPath = await getStatusDetailPathClient(status)
        if (detailPath) openStatusPath(detailPath)
      })()
    },
    [openStatusPath]
  )
  const showMedia = useCallback(
    (
      medias: Attachment[],
      index: number,
      actualStatus: StatusNote | StatusPoll
    ) => {
      setModalMedias({
        medias,
        tags: actualStatus.tags,
        initialSelection: index,
        albumsOwnerId: getAlbumsOwnerId(currentActor, actualStatus)
      })
    },
    [currentActor]
  )

  const prioritizedRowIndex = useMemo(
    () => (prioritizeFirstMedia ? getPrioritizedRowIndex(statuses) : -1),
    [prioritizeFirstMedia, statuses]
  )

  if (statuses.length === 0) return null

  // Authoring actions require a signed-in actor and an interactive feed. When
  // either is missing (logged-out landing feed, admin read-only view) the
  // action row is hidden anyway, so leaving the handlers off keeps it inert.
  const canCompose = Boolean(currentActor) && showActions

  return (
    <>
      <section
        className={cn(
          // `divide-border` keeps the hairlines on the theme border color in
          // dark mode. No `overflow-hidden`: posts render non-portaled overlays
          // (edit-history panel, inline error bubbles) that must escape the box.
          'w-full min-w-0 divide-y divide-border',
          POST_LIST_FRAME_CLASS,
          MOBILE_FEED_SURFACE_CLASS,
          className
        )}
      >
        {statuses.map((status, index) => {
          const replacement = renderReplacement?.(status)
          if (replacement) {
            return <Fragment key={status.id}>{replacement}</Fragment>
          }
          return (
            <PostListItem
              key={status.id}
              className="first:rounded-t-lg last:rounded-b-lg"
              status={status}
              isPinned={isPinned}
              prioritizeMedia={index === prioritizedRowIndex}
              host={host}
              currentTime={currentTime}
              currentActor={currentActor}
              showActions={showActions}
              showReadOnlyStats={showReadOnlyStats}
              postLineLimit={postLineLimit}
              canCompose={canCompose}
              // Anchor on the wrapper row id (unique per row), not the unwrapped
              // target id, so a boost and its original — or two boosts of the
              // same post — don't both open a composer.
              activeComposer={
                currentActor && composer.active?.anchorId === status.id
                  ? composer.active
                  : null
              }
              isMediaUploadEnabled={isMediaUploadEnabled}
              openReply={composer.openReply}
              openQuote={composer.openQuote}
              openEdit={composer.openEdit}
              close={composer.close}
              onOpenStatus={openStatus}
              onShowMedia={showMedia}
              onStatusCreated={onStatusCreated}
              onPostUpdated={onPostUpdated}
              onPostDeleted={onPostDeleted}
              onBookmarkChanged={onBookmarkChanged}
              onLikeChanged={onLikeChanged}
              onReactionsChanged={onReactionsChanged}
            />
          )
        })}
      </section>
      <OwnPostMediasModal
        medias={modalMedias?.medias ?? null}
        tags={modalMedias?.tags ?? null}
        initialSelection={modalMedias?.initialSelection ?? 0}
        albumsOwnerId={modalMedias?.albumsOwnerId}
        onClosed={() => setModalMedias(null)}
      />
    </>
  )
}
