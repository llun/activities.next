'use client'

import { Activity, Calendar, ExternalLink, type LucideIcon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { CSSProperties, FC, ReactNode, useMemo } from 'react'

import { Actions } from '@/lib/components/posts/actions/actions'
import { getReplyCount } from '@/lib/components/posts/actions/replyCount'
import { ActorAvatar } from '@/lib/components/posts/actor'
import { Attachments } from '@/lib/components/posts/attachments'
import { InlineStatusComposer } from '@/lib/components/posts/lazy-inline-status-composer'
import { getOpenedPostLabel } from '@/lib/components/posts/openedPostLabel'
import { getPostTranslation } from '@/lib/components/posts/post-body'
import { QuoteCard } from '@/lib/components/posts/quote-card'
import { ReactionRow } from '@/lib/components/posts/reaction-row'
import { TranslateContent } from '@/lib/components/posts/translate-content'
import { TranslationProvider } from '@/lib/components/posts/translation-context'
import { useInlineComposer } from '@/lib/components/posts/useInlineComposer'
import { useReactionState } from '@/lib/components/posts/useReactionState'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import { Alert } from '@/lib/components/surface/Alert'
import {
  StatStrip,
  type StatStripColumns
} from '@/lib/components/surface/StatStrip'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { getGearKindForActivityType } from '@/lib/services/fitness-files/sportTypes'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { getMention } from '@/lib/types/domain/actorHelpers'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import {
  getFitnessSourceLabel,
  normalizeFitnessSourceUrl
} from '@/lib/utils/fitness'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

import {
  ActivityContentWarning,
  type ActivityContentWarnings
} from './ActivityContentWarning'
import { ActivityGearMeta } from './ActivityGearMeta'
import { ActivityReplies } from './ActivityReplies'
import { ActivityStartTime } from './ActivityStartTime'
import { RecordingLine } from './FitnessRecordingPicker'
import { StatusStatStrip } from './StatusStatStrip'
import { VISIBILITY_META, getActivityLabel } from './activityLabels'
import type { AddRecording } from './useAddRecording'
import type { FitnessGearAssignment } from './useFitnessGearAssignment'
import type { MakePrimaryRecording } from './useMakePrimaryRecording'
import type { StatusFitnessFiles } from './useStatusFitnessFiles'

/**
 * Which attachment is the route map the server rendered for this activity:
 * the one flagged `isRouteMap`, else the one named "route map" (a map the
 * flag does not mark), else the first attachment of a file with map data,
 * else none. The post's media strip leaves it out (the Overview section draws
 * the route itself, falling back to this image).
 */
export const getRouteMapAttachmentIndex = (
  attachments: Attachment[],
  hasMapData: boolean
): number => {
  const flagged = attachments.findIndex((attachment) => attachment.isRouteMap)
  if (flagged >= 0) return flagged
  const named = attachments.findIndex((attachment) =>
    attachment.name.toLowerCase().includes('route map')
  )
  if (named >= 0) return named
  if (hasMapData && attachments.length > 0) return 0
  return -1
}

/**
 * The post body's side padding, written three ways that must agree: the body's
 * padding class, the figure band's negative margin that bleeds it back out to
 * the edges, and the CSS length the media strip bleeds by. Tailwind needs the
 * class names spelled out, so they are literals here; a test ties them to the
 * same length.
 */
export const POST_BODY_PADDING_CLASS = 'p-4'
export const POST_BAND_BLEED_CLASS = '-mx-4'
export const POST_MEDIA_BLEED = '1rem'

const CAPTION_CLASS =
  'mt-3 text-sm leading-relaxed break-words markdown-content'
// Inside a warning's card the caption sits as a post's does in the feed.
const CAPTION_IN_WARNING_CLASS =
  'mt-1 text-sm leading-relaxed break-words markdown-content'

export interface ActivityTile {
  key: string
  label: string
  icon: LucideIcon
  value: string
  unit?: string
  accent?: boolean
}

/**
 * One of the post's headline figures: a small uppercase label with its icon,
 * the value, and its unit under it. It is a cell of the edge-to-edge band, so
 * it has no border or radius of its own: the band's 1px gaps draw the dividers.
 */
const ActivityTileCell: FC<{ tile: ActivityTile }> = ({ tile }) => {
  const Icon = tile.icon
  return (
    <div
      data-testid={`activity-tile-${tile.key}`}
      className="grid min-w-0 gap-0.5 bg-background px-4 py-3"
    >
      <span className="flex items-center gap-1 font-mono text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{tile.label}</span>
      </span>
      <span
        className={cn(
          'text-2xl font-semibold whitespace-nowrap tabular-nums',
          // After the size class: tailwind-merge reads `text-2xl` as setting a
          // line height too, and would drop an earlier `leading-*`.
          'leading-tight',
          tile.accent && 'text-primary-text'
        )}
      >
        {tile.value}
      </span>
      {tile.unit ? (
        <span className="text-xs text-muted-foreground">{tile.unit}</span>
      ) : null}
    </div>
  )
}

export interface ActivityPostFrameProps {
  host: string
  currentTime: number
  currentActor?: ActorProfile | null
  status: StatusNote
  replies: Status[]
  /** The conversation above the activity, root first. */
  ancestors?: Status[]
  hasMoreAncestors?: boolean
  hasMoreDescendants?: boolean
  onLoadMoreAncestors?: () => void
  onLoadMoreDescendants?: () => void
  loadingMore?: 'ancestors' | 'descendants' | null
  loadMoreError?: 'ancestors' | 'descendants' | null
  isMediaUploadEnabled?: boolean
  isOwner: boolean
  files: StatusFitnessFiles
  gear: FitnessGearAssignment
  primary: MakePrimaryRecording
  /** The owner's "Add recording"; absent for everyone else. */
  addRecording?: AddRecording
  /** The owner's Compare page for this activity's recordings, when it has two. */
  compareHref?: string | null
  /** Index of the route map image in `status.attachments`, or -1. */
  mapAttachmentIndex: number
  tiles: ActivityTile[]
  /**
   * Shown where the figures go while the activity is not ready: processing,
   * or the file failed (see `ActivityProcessingState`).
   */
  statePanel?: ReactNode
  /** The post's warnings (`useActivityContentWarnings`), shared with the map. */
  contentWarnings: ActivityContentWarnings
  onShowAttachment: (allMedias: Attachment[], selectedIndex: number) => void
  /**
   * The sections that read the recording (map, analysis, splits). They sit
   * directly under the post's headline figures and action row, and the thread
   * (follow-ups and replies) comes after them.
   */
  sections?: ReactNode
}

/**
 * The activity's post: who and when, the recording it is drawn from, the
 * caption, the photos (the status media strip), the headline figures, the
 * reactions and action row, then the recording's sections (`sections`), and the
 * replies after them.
 *
 * It is laid out like the focused post on the post page, not as a box inside
 * the page card: flush under the page header, no border or radius of its own,
 * sections divided by full-width hairlines. The headline figures are an
 * edge-to-edge band. The line between the post and the sections under it belongs
 * to the sections column (its `border-t`), not to the post, so an empty column
 * takes the line with it.
 */
export const ActivityPostFrame: FC<ActivityPostFrameProps> = ({
  host,
  currentTime,
  currentActor,
  status,
  replies,
  ancestors,
  hasMoreAncestors,
  hasMoreDescendants,
  onLoadMoreAncestors,
  onLoadMoreDescendants,
  loadingMore,
  loadMoreError,
  isMediaUploadEnabled,
  isOwner,
  files,
  gear,
  primary,
  addRecording,
  compareHref,
  mapAttachmentIndex,
  tiles,
  statePanel,
  contentWarnings,
  onShowAttachment,
  sections
}) => {
  const router = useRouter()
  const { fitness, fitnessFiles, setSelectedFitnessFileId } = files
  // One live region for both recording actions: whichever is in flight, else
  // the latest result. An added recording's notice is cleared when Make primary
  // starts, so the two never show stale text over each other.
  const recordingStatusText = addRecording?.addingFileName
    ? `Adding ${addRecording.addingFileName}…`
    : primary.makingPrimaryId
      ? 'Making this the primary recording…'
      : (addRecording?.addNotice ?? primary.primaryNotice ?? '')
  // Reply, edit and quote share one composer, so only one is ever open. Reply
  // opens it at the top of the replies; edit and quote under the action row.
  const composer = useInlineComposer(Boolean(currentActor))
  // This page lays out its own post, so it holds the reaction rollups the way
  // `Post` does: the chips under the figures and the picker in the action row
  // read this one state.
  const reactionState = useReactionState({
    currentActor: currentActor ?? undefined,
    status
  })

  const { mediaCover } = usePostModeration(status)
  const actorName = status.actor?.name || status.actor?.username || 'Athlete'
  const actorHandle = status.actor ? getMention(status.actor, true) : null
  const activityLabel = getActivityLabel(fitness?.activityType ?? undefined)
  const activityStartTime = fitness?.activityStartTime ?? status.createdAt
  const visibilityMeta =
    VISIBILITY_META[getStatusVisibility(status)] ?? VISIBILITY_META.public
  const VisibilityIcon = visibilityMeta.icon
  const fitnessSourceUrl = normalizeFitnessSourceUrl(fitness?.sourceUrl)
  // The caption goes through the same pipeline `Post` uses, so it looks
  // exactly like this post's caption in the timeline. Memoized: it re-parses
  // HTML and the page re-renders on every chart hover.
  const caption = useMemo(
    () =>
      cleanClassName(getSafeSanitizedHtml(status.sanitizedHtml, status.text), {
        // The quote card below stands for the quote, so the "RE: <link>"
        // fallback in the text is hidden, as in the feed.
        hideQuoteInline: Boolean(status.quote),
        host,
        tags: status.tags
      }),
    [host, status]
  )
  // The post's own media strip, without the route map image: the Overview
  // section shows the route.
  const mediaStatus = useMemo<StatusNote>(
    () =>
      mapAttachmentIndex >= 0
        ? {
            ...status,
            attachments: status.attachments.filter(
              (_, index) => index !== mapAttachmentIndex
            )
          }
        : status,
    [mapAttachmentIndex, status]
  )
  // Owner only, matching the endpoint: the raw upload carries the whole track,
  // including the ends a privacy location trims off, so it 404s for anyone
  // else. It follows the selected recording.
  const sourceHref =
    isOwner && fitness?.id
      ? `/api/v1/fitness-files/${encodeURIComponent(fitness.id)}`
      : undefined

  const hasReactions = reactionState.reactions.length > 0
  const captionClass =
    contentWarnings.label || contentWarnings.summary
      ? CAPTION_IN_WARNING_CLASS
      : CAPTION_CLASS
  // The same rule as a post: signed-in readers get the inline Translate under
  // the caption, the author gets "Translate…" in the post menu.
  const { isTranslatable, translationLanguage, inlineTranslation } =
    getPostTranslation(status, Boolean(currentActor), currentActor?.id)

  const isEditingOrQuoting =
    Boolean(currentActor) &&
    composer.active?.anchorId === status.id &&
    composer.active.mode !== 'reply'

  return (
    <TranslationProvider
      // Another post's translation starts over; what the frame holds (the
      // replies' paging and expansion) starts over with it, as for a new post.
      key={status.id}
      statusId={status.id}
      language={translationLanguage}
      enabled={isTranslatable}
      inline={inlineTranslation}
    >
      {/* No `overflow-hidden`: the action row's error tooltips and its
      edit-history panel do not portal, so a clip here would cut them off. */}
      <article
        data-slot="fitness-card"
        className={cn(
          'bg-background',
          // Signed out there is no `Header` above the post (the page card has
          // only an `sr-only` heading), so the post is what meets the card's top
          // corners, and its background would paint over them if square. Signed
          // in, the header's own clipped wrapper takes them. The bottom corners
          // are always round: this article, which holds the sections and the
          // replies, is the card's last child.
          'rounded-b-lg',
          !currentActor && 'rounded-t-lg'
        )}
      >
        <ActivityReplies
          host={host}
          currentActor={currentActor}
          currentTime={currentTime}
          status={status}
          replies={replies}
          ancestors={ancestors}
          hasMoreAncestors={hasMoreAncestors}
          hasMoreDescendants={hasMoreDescendants}
          onLoadMoreAncestors={onLoadMoreAncestors}
          onLoadMoreDescendants={onLoadMoreDescendants}
          loadingMore={loadingMore}
          loadMoreError={loadMoreError}
          isMediaUploadEnabled={isMediaUploadEnabled}
          composer={composer}
          onShowAttachment={onShowAttachment}
          afterPost={sections}
        >
          <div
            // What "Load earlier posts" keeps still while posts land above it.
            data-activity-post
            data-post-row={status.id}
            data-post-label={getOpenedPostLabel(status, currentTime)}
            className={cn(
              POST_BODY_PADDING_CLASS,
              // The figure band ends the body and the action row's `border-t` is
              // the one line under it, so the body must not pad below it. With
              // reaction chips after the band, the band draws its own `border-b`
              // and the chips sit in the padded space under it instead.
              tiles.length > 0 && !hasReactions && 'pb-0'
            )}
            style={
              {
                // The media strip runs to the post's edges: it bleeds out by the
                // body's own padding on each side.
                '--post-media-bleed-left': POST_MEDIA_BLEED,
                '--post-media-bleed-right': POST_MEDIA_BLEED
              } as CSSProperties
            }
          >
            <div className="flex items-center gap-3">
              <div className="shrink-0">
                <ActorAvatar
                  actor={status.actor}
                  actorId={status.actorId}
                  statusUrl={status.url}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">
                  {actorName}
                </div>
                {actorHandle ? (
                  <div className="truncate text-xs text-muted-foreground">
                    {actorHandle}
                  </div>
                ) : null}
              </div>
              <Badge tone="primary" className="shrink-0 gap-1.5 py-1">
                <Activity className="size-3.5" aria-hidden="true" />{' '}
                {activityLabel}
              </Badge>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="size-3.5" />{' '}
                <ActivityStartTime timestamp={activityStartTime} />
              </span>
              {/* Each "·" wraps with the item after it, never alone at the
              end of a line. */}
              <span className="inline-flex items-center gap-x-2">
                <span aria-hidden="true">·</span>
                <span
                  className="inline-flex items-center gap-1.5"
                  title={visibilityMeta.label}
                >
                  <VisibilityIcon className="size-3.5" /> {visibilityMeta.label}
                </span>
              </span>
              <ActivityGearMeta
                isOwner={isOwner}
                gearId={gear.selectedGearId}
                gearName={fitness?.gearName ?? null}
                distanceMeters={gear.assignedGear?.distanceMeters ?? null}
                kind={
                  gear.assignedGear?.kind ??
                  getGearKindForActivityType(fitness?.activityType)
                }
              />
            </div>

            {gear.gearErrorMessage ? (
              <Alert
                compact
                id="activity-gear-error"
                className="mt-2"
                title={gear.gearErrorMessage}
              />
            ) : null}

            <RecordingLine
              files={fitnessFiles}
              selected={fitness}
              isOwner={isOwner}
              downloadHref={sourceHref}
              triggerRef={primary.recordingTriggerRef}
              onSelect={setSelectedFitnessFileId}
              onMakePrimary={(fileId) => {
                addRecording?.clearNotice()
                void primary.handleMakePrimary(fileId)
              }}
              makingPrimaryId={primary.makingPrimaryId}
              compareHref={compareHref}
              addRecording={
                addRecording
                  ? {
                      inputRef: addRecording.inputRef,
                      buttonRef: addRecording.buttonRef,
                      busy: addRecording.addingFileName !== null,
                      onChoose: addRecording.chooseFile,
                      onFileChange: (event) =>
                        void addRecording.handleFileChange(event)
                    }
                  : undefined
              }
            />

            {/* The failure is an Alert with a Retry for the same file. Pending and
            done share one live region that is always mounted (empty when
            idle): a region added together with its text is not reliably
            announced, one that already exists and then changes is. */}
            {primary.primaryError ? (
              <Alert
                className="mt-2"
                title={primary.primaryError.message}
                onRetry={primary.retryMakePrimary}
              />
            ) : null}
            {/* A refused recording says why (the match rule), names the file
            that was not added, and offers another pick right there. */}
            {addRecording?.addError ? (
              <Alert
                className="mt-2"
                title={addRecording.addError.title}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addRecording.chooseAnotherFile}
                  >
                    Choose another file
                  </Button>
                }
              >
                {[
                  addRecording.addError.description,
                  `${addRecording.addError.fileName} wasn't added.`
                ]
                  .filter(Boolean)
                  .join(' ')}
              </Alert>
            ) : null}
            <p
              role="status"
              className={cn(
                'text-xs text-muted-foreground',
                recordingStatusText && 'mt-1'
              )}
            >
              {recordingStatusText}
            </p>

            {fitnessSourceUrl ? (
              <div className="mt-1 text-sm">
                <a
                  href={fitnessSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  <ExternalLink className="size-3.5 shrink-0" />
                  {getFitnessSourceLabel(fitnessSourceUrl)}
                </a>
              </div>
            ) : null}

            {/* What the post's warning holds here: the caption, the photos and
            the quoted post (the route map in Overview waits with them). The
            link card stays out, as beside any activity in the feed. */}
            <ActivityContentWarning
              warnings={contentWarnings}
              tags={status.tags}
            >
              <TranslateContent
                statusId={status.id}
                language={translationLanguage}
                inline={inlineTranslation}
                contentClassName={captionClass}
              >
                <div className={captionClass}>{caption}</div>
              </TranslateContent>

              <Attachments
                status={mediaStatus}
                onMediaSelected={(medias, index) =>
                  onShowAttachment(medias, index)
                }
                cover={mediaCover}
              />

              {status.quote ? (
                <QuoteCard quote={status.quote} currentTime={currentTime} />
              ) : null}
            </ActivityContentWarning>

            {tiles.length > 0 ? (
              <StatStrip
                variant="band"
                data-testid="activity-figure-band"
                columns={Math.min(tiles.length, 5) as StatStripColumns}
                className={cn(
                  POST_BAND_BLEED_CLASS,
                  'mt-4 border-t',
                  hasReactions && 'border-b'
                )}
              >
                {tiles.map((tile) => (
                  <ActivityTileCell key={tile.key} tile={tile} />
                ))}
              </StatStrip>
            ) : null}

            {statePanel}

            {hasReactions ? (
              // Gated on the wrapper: the row renders nothing on an unreacted post,
              // and an ungated wrapper would leave dead space under the figures.
              <div data-testid="reaction-chips">
                <ReactionRow state={reactionState} />
              </div>
            ) : null}
          </div>

          <div className="border-t px-4 py-2.5">
            {/* The shared action row: the same actions and spacing as every other
            surface. `fullBleed` off because this footer's padding already
            puts the row at the post's left edge. `Actions` renders nothing
            without a viewer, so a signed-out visitor gets the read-only
            counts in its place rather than an empty footer. */}
            {currentActor ? (
              <Actions
                host={host}
                currentActor={currentActor}
                currentTime={currentTime}
                status={status}
                showActions
                fullBleed={false}
                reactionState={reactionState}
                editable={isOwner}
                extraMenuItems={gear.gearMenuItems}
                // Always a reply to this post: the page is the post itself.
                onReply={() => composer.openReply(status, status.id)}
                onEdit={(target) => composer.openEdit(target, status.id)}
                onQuote={(target) => composer.openQuote(target, status.id)}
                onShowAttachment={onShowAttachment}
              />
            ) : (
              <StatusStatStrip
                boosts={status.totalShares ?? 0}
                likes={status.totalLikes ?? 0}
                // The post's own count, as the signed-in reply button shows it:
                // not the loaded replies, which leave some out and count the
                // athlete's follow-ups.
                replies={getReplyCount(status)}
              />
            )}
          </div>

          {/* Edit and quote open under the post they change, as in the timeline.
          The `key` remounts it when the mode changes rather than carrying a
          quote's draft into an edit. */}
          {isEditingOrQuoting && currentActor && composer.active ? (
            <div className="px-4 pb-4">
              <InlineStatusComposer
                key={`${composer.active.mode}-${composer.active.anchorId}`}
                host={host}
                profile={currentActor}
                mode={composer.active.mode}
                status={composer.active.status}
                isMediaUploadEnabled={isMediaUploadEnabled}
                onCancel={composer.close}
                onCreated={() => router.refresh()}
                onUpdated={() => router.refresh()}
              />
            </div>
          ) : null}
        </ActivityReplies>
      </article>
    </TranslationProvider>
  )
}
