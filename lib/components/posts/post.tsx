'use client'

import { Pin, Repeat2 } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { useRefreshedStatus } from '@/lib/client/refreshedStatuses'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import type { Actor } from '@/lib/types/database'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type {
  EditableStatus,
  Status,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { TimelineParentPreview } from '@/lib/types/domain/timeline'
import type { StatusReaction } from '@/lib/types/mastodon/statusReaction'
import { cn } from '@/lib/utils'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { Actions } from './actions/actions'
import {
  ActorAvatar,
  getActorDisplayName,
  getActorIdMention,
  getActorProfileHref
} from './actor'
import { OnMediaSelectedHandle } from './attachments'
import { HiddenPostRow } from './hidden-post-row'
import { PostBody, getPostTranslation } from './post-body'
import { PostHeader } from './post-header'
import { ReactionRow } from './reaction-row'
import { ReadOnlyStats } from './read-only-stats'
import { StatusContextIndicator } from './status-context'
import { withRefreshedStatusBody } from './statusArray'
import { ThreadLineSegment } from './thread-line'
import { TranslationProvider } from './translation-context'
import { useReactionState } from './useReactionState'

export interface PostProps {
  host?: string
  currentActor?: ActorProfile | Actor
  currentTime?: number
  status: Status
  editable?: boolean
  showActions?: boolean
  /**
   * Render a non-interactive engagement row (reply/boost/like counts) in place
   * of the action buttons. Used for read-only previews such as the logged-out
   * landing feed. Ignored when `showActions` is on.
   */
  showReadOnlyStats?: boolean
  onReply?: (status: Status) => void
  onBoost?: (status: Status) => void
  onLike?: (status: Status) => void
  onBookmark?: (status: Status) => void
  onDelete?: (status: Status) => void
  onEdit?: (status: EditableStatus) => void
  onQuote?: (status: Status) => void
  onShowEdits?: (status: Status) => void
  onPostDeleted?: (status: Status) => void
  /**
   * The viewer bookmarked or unbookmarked the post. A filing from the ⋯ menu's
   * "Bookmark folder" also passes the folder (null for unfiled), and always
   * means bookmarked.
   */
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
  onOpenStatus?: (status: Status) => void
  onShowAttachment?: OnMediaSelectedHandle
  collapsible?: boolean
  postLineLimit?: PostLineLimit
  parentPreview?: TimelineParentPreview | null
  showReplyContext?: boolean
  /**
   * The post a page is about (the status detail), rather than a row in a feed
   * or a thread. Its header row is centred on the avatar, as the design
   * system's Status detail board draws it, where a feed row aligns the header
   * to the avatar's top edge.
   */
  focused?: boolean
  /**
   * This row's first picture is the first visible media of its page region:
   * reveal it without the hydration fade (eager only where it would otherwise
   * be lazy). A `focused` post always does.
   */
  prioritizeMedia?: boolean
  isPinned?: boolean
  /**
   * Off for a row the thread line joins: the reaction chips and action row
   * then start at the text, as a run part's do, instead of reaching back
   * across the avatar column the line runs down (and every row of a joined
   * chain lines up the same way).
   */
  fullBleed?: boolean
  /**
   * Draw the thread line from under the avatar to the bottom of the post, for
   * a row the next row joins. The caller carries it on to its row's edge.
   */
  threadLineBelow?: boolean
}

// The same line as BoostStatus's, for a post pinned to its author's profile.
export const PinnedStatus: FC = () => (
  <div className="flex items-center gap-2 mb-1 text-sm text-muted-foreground ml-12">
    <Pin className="size-4" />
    <span>Pinned</span>
  </div>
)

interface BoostStatusProps {
  status: Status
}

export const BoostStatus: FC<BoostStatusProps> = ({ status }) => {
  if (status.type !== StatusType.enum.Announce) return null
  const actorName =
    getActorDisplayName(status.actor) || getActorIdMention(status.actorId)
  // Can be undefined — see `getActorProfileHref`'s doc comment for exactly
  // when, since it is not simply "no boost actor row". `ActorInfo` reads the
  // same helper for the header author and degrades to plain text the same way,
  // so the two links in a boosted post's header agree on what is linkable.
  const profileHref = getActorProfileHref(status.actor, status.actorId)

  return (
    <div className="flex items-center gap-2 mb-1 text-sm text-muted-foreground ml-12">
      <Repeat2 className="size-4" />
      <span>
        Boosted by{' '}
        {profileHref ? (
          // The third actor link in this header, and it carries what the two
          // in `actor.tsx` carry: `prefetch={false}`, because a feed renders
          // this row once per boost and `/@user@domain` is a fully dynamic
          // route that federates out for a remote actor this instance has not
          // persisted (see "Link prefetching in feeds" in docs/architecture.md), and the
          // same click guard, so opening a profile never doubles as a click on
          // whatever surface embeds the post.
          <Link
            href={profileHref}
            prefetch={false}
            className="font-medium text-foreground hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            <ActorDisplayName name={actorName} tags={status.actor?.tags} />
          </Link>
        ) : (
          <ActorDisplayName name={actorName} tags={status.actor?.tags} />
        )}
      </span>
    </div>
  )
}

export const Post: FC<PostProps> = (props) => {
  const {
    host = '',
    currentTime = Date.now(),
    status,
    onShowAttachment = () => {},
    collapsible,
    postLineLimit
  } = props
  const actualStatus = getActualStatus(status)
  // A finished background job (a fitness route map and caption) is published
  // for the feeds to take in place; the feed's own copy keeps the viewer's
  // interaction state, so only the body fields come from the refreshed copy.
  const refreshedStatus = useRefreshedStatus(actualStatus.id)
  const displayStatus: Status = refreshedStatus
    ? status.type === StatusType.enum.Announce
      ? {
          ...status,
          originalStatus: withRefreshedStatusBody(
            status.originalStatus,
            refreshedStatus
          )
        }
      : withRefreshedStatusBody(status, refreshedStatus)
    : status
  const displayActualStatus = getActualStatus(displayStatus)
  // Held here because the chips and the action-row trigger are two halves of
  // one control. An Announce wrapper carries no reactions of its own — they
  // live on the boosted status, which is what `getActualStatus` resolves to.
  const reactionState = useReactionState({
    currentActor: props.showActions
      ? (props.currentActor as ActorProfile)
      : undefined,
    status: displayActualStatus,
    onReactionsChanged: props.onReactionsChanged
  })
  // The same gate `Actions` applies to itself, hoisted so the chip row above it
  // knows whether there will be an action row under it to align with.
  const showsActionRow = Boolean(props.showActions && props.currentActor)
  const fullBleed = props.fullBleed !== false
  const { isTranslatable, translationLanguage, inlineTranslation } =
    getPostTranslation(
      displayActualStatus,
      Boolean(props.currentActor),
      props.currentActor?.id
    )
  // Lists leave hidden posts out; a thread keeps its place with one row.
  const { hidden } = usePostModeration(displayActualStatus)
  if (hidden)
    return <HiddenPostRow isReply={Boolean(displayActualStatus.reply)} />

  return (
    <TranslationProvider
      // Reset translation state cleanly if a mounted Post is reused for a
      // different status (e.g. in a virtualized feed).
      key={displayActualStatus.id}
      statusId={displayActualStatus.id}
      language={translationLanguage}
      enabled={isTranslatable}
      inline={inlineTranslation}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-1">
        {props.isPinned && <PinnedStatus />}
        <BoostStatus status={displayStatus} />
        {props.showReplyContext && (
          <StatusContextIndicator
            parentPreview={props.parentPreview}
            isReply={Boolean(displayActualStatus.reply)}
            host={host}
          />
        )}
        <div className="flex min-h-0 min-w-0 gap-3">
          <div className="relative shrink-0">
            <ActorAvatar
              actor={displayActualStatus.actor}
              actorId={displayActualStatus.actorId}
              statusUrl={displayActualStatus.url}
            />
            {props.threadLineBelow ? (
              <ThreadLineSegment className="top-[44px] bottom-0" />
            ) : null}
          </div>
          <div className="flex-1 min-h-0 min-w-0">
            <PostHeader
              status={displayStatus}
              currentTime={currentTime}
              onOpenStatus={props.onOpenStatus}
              focused={props.focused}
            />

            <PostBody
              host={host}
              currentTime={currentTime}
              status={displayStatus}
              currentActor={props.currentActor}
              collapsible={collapsible}
              postLineLimit={postLineLimit}
              onShowAttachment={onShowAttachment}
              prioritizeMedia={Boolean(props.focused || props.prioritizeMedia)}
            />

            <div className={cn(!fullBleed && showsActionRow && 'mt-2')}>
              {/* Chips sit between the content and the action row: they belong to
                the post, not to the actions, and a logged-out reader still sees
                them (read-only) while the action row is hidden. They go
                full-bleed only when that row is there to align with — on a
                read-only surface the row beneath them is `ReadOnlyStats`, which
                starts at the text, and chips hanging 52px further left would
                line up with nothing. */}
              <ReactionRow
                state={reactionState}
                fullBleed={showsActionRow && fullBleed}
              />
              <Actions
                {...props}
                status={displayStatus}
                fullBleed={fullBleed}
                currentTime={currentTime}
                reactionState={reactionState}
              />
              {props.showReadOnlyStats && !props.showActions && (
                <ReadOnlyStats status={displayStatus} />
              )}
            </div>
          </div>
        </div>
      </div>
    </TranslationProvider>
  )
}
