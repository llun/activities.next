'use client'

import { formatDistance } from 'date-fns/formatDistance'
import {
  FC,
  ReactNode,
  RefObject,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { formatCompactRelativeTime } from '@/lib/utils/formatDate'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { Actions } from './actions/actions'
import { PostMenuExtraItem } from './actions/post-menu'
import { getActorDisplayName } from './actor'
import {
  CombinedPartLabelLink,
  CombinedPartRailColumn,
  InsetReply,
  OPENED_ROW_TINT,
  RAIL_LINE,
  createShowSeparateMenuItem
} from './combined-post-list-item'
import { CombinedPart } from './combinedThreadModel'
import { HiddenPostRow } from './hidden-post-row'
import { InlineStatusComposer } from './lazy-inline-status-composer'
import { getOpenedPostLabel } from './openedPostLabel'
import { PostBody, getPostTranslation } from './post-body'
import { PostHeader } from './post-header'
import { ReactionRow } from './reaction-row'
import { ReadOnlyStats } from './read-only-stats'
import {
  LONG_RUN_MAX_PARTS,
  collapseLongRun,
  formatLongRunCollapseLabel
} from './selfThreadModel'
import { TranslationProvider } from './translation-context'
import {
  ActiveStatusComposer,
  InlineComposerControls
} from './useInlineComposer'
import { useReactionState } from './useReactionState'
import { useStatusWithRefreshedBody } from './useStatusWithRefreshedBody'

export interface SelfThreadRunProps {
  parts: readonly CombinedPart[]
  openedPartIndex?: number
  /**
   * A part to keep visible when the run collapses behind "Show N more posts
   * in this thread" — the part the opened post replies to. Unlike the opened
   * part it draws no tint and carries no `aria-current`.
   */
  anchorPartIndex?: number
  startAt?: number
  /**
   * Render only the parts before this index (the fitness page renders the
   * athlete's earlier parts above the activity, and the activity itself on
   * its own). The labels still count every part.
   */
  endBefore?: number
  /**
   * Leave the "i of n" labels out: earlier ancestors were not loaded, so the
   * run may start above what the page has and its numbers could be wrong.
   */
  hidePartNumbers?: boolean
  /**
   * Run the rail on past the last part to the run's bottom edge, where the
   * caller joins it to the next row (the next ancestor answers this run).
   */
  continueRailBelow?: boolean
  host: string
  currentTime: number
  currentActor?: ActorProfile
  showActions?: boolean
  showReadOnlyStats?: boolean
  canCompose: boolean
  activeComposer: ActiveStatusComposer | null
  isMediaUploadEnabled?: boolean
  openReply: InlineComposerControls['openReply']
  openQuote: InlineComposerControls['openQuote']
  openEdit: InlineComposerControls['openEdit']
  close: InlineComposerControls['close']
  onOpenStatus: (status: Status) => void
  onShowMedia: (
    medias: Attachment[],
    index: number,
    actualStatus: StatusNote | StatusPoll
  ) => void
  onShowSeparate?: (statusIds: string[]) => void
  /**
   * Rendered above the run's first header — the "Replying to <name> · i of n"
   * line when the run as a whole answers a part of an ancestor run.
   */
  replyingTo?: ReactNode
  focusedFooter?: ReactNode
  onReplyCreated?: (status: Status) => void
  onStatusCreated?: (status: Status) => void
  onPostUpdated?: (status: Status) => void
  onPostDeleted?: (status: Status) => void
}

interface SelfThreadPartProps {
  part: CombinedPart
  partIndex: number
  totalParts: number
  hidePartNumbers?: boolean
  isFirstHeader: boolean
  isLastRendered: boolean
  /** The rail goes on below the last part (`continueRailBelow`). */
  railContinues?: boolean
  isOpened: boolean
  lastStatus: Status
  replyingTo?: ReactNode
  openedPartRef?: RefObject<HTMLDivElement | null>
  extraMenuItems?: PostMenuExtraItem[]
  focusedFooter?: ReactNode
  host: string
  currentTime: number
  currentActor?: ActorProfile
  showActions?: boolean
  showReadOnlyStats?: boolean
  canCompose: boolean
  activeComposer: ActiveStatusComposer | null
  isMediaUploadEnabled?: boolean
  openReply: InlineComposerControls['openReply']
  openQuote: InlineComposerControls['openQuote']
  openEdit: InlineComposerControls['openEdit']
  close: InlineComposerControls['close']
  onOpenStatus: (status: Status) => void
  onShowMedia: (
    medias: Attachment[],
    index: number,
    actualStatus: StatusNote | StatusPoll
  ) => void
  onReplyCreated?: (status: Status) => void
  onStatusCreated?: (status: Status) => void
  onPostUpdated?: (status: Status) => void
  onPostDeleted?: (status: Status) => void
}

const SelfThreadPart: FC<SelfThreadPartProps> = ({
  part,
  partIndex,
  totalParts,
  hidePartNumbers = false,
  isFirstHeader,
  isLastRendered,
  railContinues = false,
  isOpened,
  lastStatus,
  replyingTo,
  openedPartRef,
  extraMenuItems,
  focusedFooter,
  host,
  currentTime,
  currentActor,
  showActions,
  showReadOnlyStats,
  canCompose,
  activeComposer,
  isMediaUploadEnabled,
  openReply,
  openQuote,
  openEdit,
  close,
  onOpenStatus,
  onShowMedia,
  onReplyCreated,
  onStatusCreated,
  onPostUpdated,
  onPostDeleted
}) => {
  const displayStatus = useStatusWithRefreshedBody(part.status)
  const actualStatus = getActualStatus(displayStatus)
  const reactionState = useReactionState({
    currentActor: showActions ? currentActor : undefined,
    status: actualStatus
  })
  const { isTranslatable, translationLanguage, inlineTranslation } =
    getPostTranslation(actualStatus, Boolean(currentActor), currentActor?.id)
  const label = hidePartNumbers
    ? undefined
    : `${partIndex + 1} of ${totalParts}`
  const compactTime = formatCompactRelativeTime(
    actualStatus.createdAt,
    currentTime
  )
  const spokenTime = formatDistance(actualStatus.createdAt, currentTime)
  const authorName = actualStatus.actor
    ? getActorDisplayName(actualStatus.actor) || actualStatus.actor.username
    : null

  const handleReply = canCompose
    ? (target: Status) => openReply(target, part.status.id)
    : undefined
  const handleEdit = canCompose
    ? (target: Parameters<typeof openEdit>[0]) =>
        openEdit(target, part.status.id)
    : undefined
  const handleQuote = canCompose
    ? (target: Status) => openQuote(target, part.status.id)
    : undefined

  const isComposingInPart = Boolean(
    activeComposer &&
    currentActor &&
    (activeComposer.anchorId === part.status.id ||
      part.insets.some((inset) => inset.id === activeComposer.anchorId))
  )

  const insetReplies = part.insets.map((inset) => (
    <div
      key={inset.id}
      data-node-id={inset.id}
      data-open-row=""
      data-post-row={inset.id}
      data-testid={`status-${inset.id}`}
    >
      <InsetReply
        status={inset}
        host={host}
        currentTime={currentTime}
        currentActor={currentActor}
        showActions={showActions}
        postLineLimit={0}
        onReply={
          canCompose ? (target) => openReply(target, inset.id) : undefined
        }
        onEdit={canCompose ? (target) => openEdit(target, inset.id) : undefined}
        onQuote={
          canCompose ? (target) => openQuote(target, inset.id) : undefined
        }
        onPostDeleted={onPostDeleted}
        onOpenStatus={onOpenStatus}
        onShowMedia={onShowMedia}
      />
    </div>
  ))

  const composerBlock =
    isComposingInPart && activeComposer && currentActor ? (
      <div className="mt-3">
        <InlineStatusComposer
          key={`${activeComposer.mode}-${activeComposer.anchorId}`}
          host={host}
          profile={currentActor}
          mode={activeComposer.mode}
          status={activeComposer.status}
          isMediaUploadEnabled={isMediaUploadEnabled}
          onCancel={close}
          onReplyCreated={onReplyCreated}
          onCreated={onStatusCreated}
          onUpdated={onPostUpdated}
        />
      </div>
    ) : null

  const { hidden } = usePostModeration(actualStatus)
  if (hidden) {
    return (
      <div
        id={part.status.id}
        data-node-id={part.status.id}
        data-open-row=""
        data-testid={`status-${part.status.id}`}
        className="flex min-h-0 min-w-0 gap-3"
      >
        <CombinedPartRailColumn
          actualStatus={actualStatus}
          isFirst={isFirstHeader}
          isLast={isLastRendered && !railContinues}
          isOpened={isOpened}
          hideAvatar
        />
        <div
          className={cn('min-h-0 min-w-0 flex-1', !isLastRendered && 'pb-3')}
        >
          <HiddenPostRow isReply={Boolean(actualStatus.reply)} />
          {insetReplies}
          {composerBlock}
        </div>
      </div>
    )
  }

  return (
    <TranslationProvider
      key={actualStatus.id}
      statusId={actualStatus.id}
      language={translationLanguage}
      enabled={isTranslatable}
      inline={inlineTranslation}
    >
      <div
        ref={isOpened ? openedPartRef : undefined}
        // In-page anchor for links to this part, e.g. the opened post's
        // "Replying to i of n" line.
        id={part.status.id}
        data-node-id={part.status.id}
        data-open-row=""
        data-post-row={part.status.id}
        data-post-label={
          isOpened ? getOpenedPostLabel(actualStatus, currentTime) : undefined
        }
        data-testid={`status-${part.status.id}`}
        aria-current={isOpened ? 'location' : undefined}
        tabIndex={-1}
        className={cn(
          'flex min-h-0 min-w-0 gap-3 focus:outline-none',
          isOpened && OPENED_ROW_TINT,
          // The focused card pads its top by 16px: reach through it so the
          // tint on the first part meets the card edge, rounded as the card is.
          isOpened && isFirstHeader && '-mt-4 rounded-t-[inherit] pt-[22px]'
        )}
      >
        <CombinedPartRailColumn
          actualStatus={actualStatus}
          isFirst={isFirstHeader}
          isLast={isLastRendered && !railContinues}
          isOpened={isOpened}
        />

        <div
          className={cn('min-h-0 min-w-0 flex-1', !isLastRendered && 'pb-3')}
        >
          {isFirstHeader ? (
            <>
              {replyingTo}
              <PostHeader
                status={displayStatus}
                currentTime={currentTime}
                onOpenStatus={isOpened ? undefined : onOpenStatus}
                lastStatus={lastStatus}
                focused={isOpened}
              />
            </>
          ) : (
            <div className="relative flex min-h-6 items-center justify-between gap-2 text-xs text-muted-foreground">
              {isOpened ? (
                // The opened part shows its full date, as an opened post does.
                <span>
                  {[authorName, label].filter(Boolean).join(' · ')}
                  {authorName || label ? ' · ' : null}
                  <FormattedTime
                    value={actualStatus.createdAt}
                    format="dateTime"
                    className="whitespace-nowrap"
                  />
                </span>
              ) : (
                <CombinedPartLabelLink
                  status={displayStatus}
                  label={label}
                  compactTime={compactTime}
                  spokenTime={spokenTime}
                  onOpenStatus={onOpenStatus}
                />
              )}
            </div>
          )}

          <PostBody
            host={host}
            currentTime={currentTime}
            status={displayStatus}
            currentActor={currentActor}
            onShowAttachment={(medias, mediaIndex) =>
              onShowMedia(medias, mediaIndex, actualStatus)
            }
            prioritizeMedia={isOpened}
          />

          <div className="mt-2">
            <ReactionRow state={reactionState} fullBleed={false} />
            <Actions
              host={host}
              currentActor={currentActor}
              currentTime={currentTime}
              status={displayStatus}
              editable={
                Boolean(currentActor) &&
                currentActor?.id === actualStatus.actorId
              }
              showActions={showActions}
              reactionState={reactionState}
              fullBleed={false}
              extraMenuItems={extraMenuItems}
              onReply={handleReply}
              onEdit={handleEdit}
              onQuote={handleQuote}
              onPostDeleted={onPostDeleted}
            />
            {showReadOnlyStats && !showActions ? (
              <ReadOnlyStats status={displayStatus} />
            ) : null}
          </div>

          {isOpened ? focusedFooter : null}

          {insetReplies}

          {composerBlock}
        </div>
      </div>
    </TranslationProvider>
  )
}

export const SelfThreadRun: FC<SelfThreadRunProps> = ({
  parts,
  openedPartIndex = -1,
  anchorPartIndex,
  startAt = 0,
  endBefore,
  hidePartNumbers = false,
  continueRailBelow = false,
  host,
  currentTime,
  currentActor,
  showActions,
  showReadOnlyStats,
  canCompose,
  activeComposer,
  isMediaUploadEnabled,
  openReply,
  openQuote,
  openEdit,
  close,
  onOpenStatus,
  onShowMedia,
  onShowSeparate,
  replyingTo,
  focusedFooter,
  onReplyCreated,
  onStatusCreated,
  onPostUpdated,
  onPostDeleted
}) => {
  const [isExpanded, setIsExpanded] = useState(false)
  const openedPartRef = useRef<HTMLDivElement | null>(null)
  const runRef = useRef<HTMLDivElement | null>(null)
  const focusAfterExpandRef = useRef<string | null>(null)

  const longRun = useMemo(
    () =>
      collapseLongRun(
        parts,
        openedPartIndex,
        LONG_RUN_MAX_PARTS,
        anchorPartIndex
      ),
    [parts, openedPartIndex, anchorPartIndex]
  )
  const showCollapsedView = longRun.isCollapsed && !isExpanded

  const renderedIndices = useMemo(() => {
    const end = Math.min(endBefore ?? parts.length, parts.length)
    const inRange = (index: number) => index >= startAt && index < end
    if (!showCollapsedView) {
      return parts.map((_, index) => index).filter(inRange)
    }
    const indexSet = new Set<number>(longRun.visiblePartIndices.filter(inRange))
    if (startAt < end) {
      indexSet.add(startAt)
      // The last rendered part stays: it is the one whatever follows the run
      // (the activity) answers.
      indexSet.add(end - 1)
    }
    return [...indexSet].sort((a, b) => a - b)
  }, [showCollapsedView, longRun.visiblePartIndices, parts, startAt, endBefore])

  // The button that revealed the parts unmounts with its row; hand focus to
  // the first part it revealed so keyboard users keep their place.
  useEffect(() => {
    const id = focusAfterExpandRef.current
    if (!isExpanded || !id) return
    focusAfterExpandRef.current = null
    runRef.current
      ?.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
      ?.focus()
  }, [isExpanded])

  useEffect(() => {
    if (openedPartIndex <= 0) return
    const el = openedPartRef.current
    if (!el || typeof el.scrollIntoView !== 'function') return
    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
    el.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'nearest'
    })
  }, [openedPartIndex])

  if (renderedIndices.length === 0) return null

  const lastStatus = parts[parts.length - 1].status
  const separateItem: PostMenuExtraItem | null = onShowSeparate
    ? createShowSeparateMenuItem(() =>
        onShowSeparate(
          parts.flatMap((part) => [
            part.status.id,
            ...part.insets.map((inset) => inset.id)
          ])
        )
      )
    : null

  return (
    <div
      ref={runRef}
      data-testid="self-thread-run"
      data-combined-post
      className="rounded-t-[inherit]"
    >
      {renderedIndices.map((partIndex, renderPos) => {
        const part = parts[partIndex]
        const isFirstHeader = partIndex === 0
        const isLastRendered = renderPos === renderedIndices.length - 1
        const isOpened = partIndex === openedPartIndex
        const nextRenderedIndex = renderedIndices[renderPos + 1]
        const hiddenGapCount =
          showCollapsedView && nextRenderedIndex !== undefined
            ? nextRenderedIndex - partIndex - 1
            : 0

        return (
          <div
            key={part.status.id}
            className={isFirstHeader ? 'rounded-t-[inherit]' : undefined}
          >
            <SelfThreadPart
              part={part}
              partIndex={partIndex}
              totalParts={parts.length}
              hidePartNumbers={hidePartNumbers}
              isFirstHeader={isFirstHeader}
              isLastRendered={isLastRendered}
              railContinues={continueRailBelow}
              isOpened={isOpened}
              lastStatus={lastStatus}
              replyingTo={isFirstHeader ? replyingTo : undefined}
              openedPartRef={openedPartRef}
              extraMenuItems={
                isFirstHeader && separateItem ? [separateItem] : undefined
              }
              focusedFooter={focusedFooter}
              host={host}
              currentTime={currentTime}
              currentActor={currentActor}
              showActions={showActions}
              showReadOnlyStats={showReadOnlyStats}
              canCompose={canCompose}
              activeComposer={activeComposer}
              isMediaUploadEnabled={isMediaUploadEnabled}
              openReply={openReply}
              openQuote={openQuote}
              openEdit={openEdit}
              close={close}
              onOpenStatus={onOpenStatus}
              onShowMedia={onShowMedia}
              onReplyCreated={onReplyCreated}
              onStatusCreated={onStatusCreated}
              onPostUpdated={onPostUpdated}
              onPostDeleted={onPostDeleted}
            />

            {hiddenGapCount > 0 ? (
              <div
                data-testid="self-thread-collapse-row"
                className="flex min-w-0 gap-3"
              >
                <div className="relative w-10 shrink-0">
                  <span
                    aria-hidden="true"
                    className={cn(RAIL_LINE, 'inset-y-0')}
                  />
                </div>
                <div className="min-w-0 flex-1 pb-3">
                  <button
                    type="button"
                    onClick={() => {
                      focusAfterExpandRef.current =
                        parts[partIndex + 1].status.id
                      setIsExpanded(true)
                    }}
                    className="rounded-sm text-xs font-medium text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    {formatLongRunCollapseLabel(hiddenGapCount)}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
