'use client'

import { Activity, ChevronRight, ExternalLink } from 'lucide-react'
import { FC, useId, useState, useSyncExternalStore } from 'react'

import { getActivityLabel } from '@/app/(timeline)/[actor]/[status]/activityLabels'
import {
  getResolvedLinkPreviewEntry,
  subscribeStatusLinkPreview
} from '@/lib/client/pendingLinkPreviews'
import { FormattedTime } from '@/lib/components/formatted-time'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { Badge } from '@/lib/components/ui/badge'
import type { Actor } from '@/lib/types/database'
import { PostLineLimit } from '@/lib/types/database/rows'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { isRenderableAttachment } from '@/lib/types/domain/attachmentHelpers'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import {
  formatFitnessDistance,
  formatFitnessDuration,
  formatFitnessElevation,
  getFitnessPaceOrSpeed,
  getFitnessSourceLabel,
  normalizeFitnessSourceUrl
} from '@/lib/utils/fitness'
import { getDeviceDisplayLabel } from '@/lib/utils/fitnessDeviceBrands'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

import { BrandedDeviceLink } from './BrandedDeviceLink'
import { Attachments, OnMediaSelectedHandle } from './attachments'
import { CollapsibleContent } from './collapsible-content'
import { ContentWarning } from './content-warning'
import { FitnessProcessingProgress } from './fitness-processing-progress'
import { LinkPreviewCard } from './link-preview-card'
import { Poll } from './poll'
import { QuoteCard } from './quote-card'
import { FITNESS_RETRY_COPY, RetryFitnessButton } from './retry-fitness-button'
import { StatusDetailLink } from './status-detail-link'
import { TranslateContent } from './translate-content'
import { useStatusWithRefreshedBody } from './useStatusWithRefreshedBody'

/**
 * What a post's `TranslationProvider` is given. Only signed-in viewers are
 * offered translation (the API needs a token); this keeps the public landing
 * feed free of dead Translate buttons. The content-detected language is
 * preferred over the declared one: a post mislabeled (or defaulted) to the
 * viewer's language but actually written in another one would otherwise never
 * offer the control, and a post mislabeled the other way would show a dead
 * en→en-equivalent button. See lib/services/language-detection.
 */
export const getPostTranslation = (
  actualStatus: StatusNote | StatusPoll,
  hasViewer: boolean,
  currentActorId?: string
) => ({
  isTranslatable: hasViewer,
  // The author's own posts never carry the inline Translate control (it would
  // sit under a post they just wrote in their own language); they can still
  // translate one from the post menu.
  inlineTranslation: !(
    currentActorId && currentActorId === actualStatus.actorId
  ),
  translationLanguage: hasViewer
    ? (actualStatus.detectedLanguage ?? actualStatus.language)
    : null
})

interface PostBodyProps {
  host: string
  currentTime: number
  /** The row's status (the Announce wrapper for a boost). */
  status: Status
  currentActor?: ActorProfile | Actor
  collapsible?: boolean
  postLineLimit?: PostLineLimit
  onShowAttachment?: OnMediaSelectedHandle
  /** Reveal this post's first picture without the hydration fade (eager only where it would otherwise be lazy). */
  prioritizeMedia?: boolean
  /** Opens the post's page; given in feeds, where a finished activity gets a "View activity" link. */
  onOpenStatus?: (status: Status) => void
}

const getEmptyLinkPreviewSnapshot = () => null

const useResolvedLinkPreviewEntry = (statusId: string) =>
  useSyncExternalStore(
    (listener) => subscribeStatusLinkPreview(statusId, listener),
    () => getResolvedLinkPreviewEntry(statusId),
    getEmptyLinkPreviewSnapshot
  )

/**
 * Everything a post shows under its header: the content (behind its content
 * warning), a fitness activity, poll, media, link preview and quote card. Must
 * render inside the post's `TranslationProvider`. Shared by `Post` and the
 * timeline's combined posts, which stack several of these under one header.
 */
export const PostBody: FC<PostBodyProps> = ({
  host,
  currentTime,
  status: statusProp,
  currentActor,
  collapsible,
  postLineLimit,
  onShowAttachment = () => {},
  prioritizeMedia = false,
  onOpenStatus
}) => {
  const status = useStatusWithRefreshedBody(statusProp)
  // Every finished card's "View activity" reads the same; its file name
  // tells a links list which activity each one opens.
  const fitnessFileNameId = useId()
  const actualStatus = getActualStatus(status)
  // Hiding is the list's job (the row is skipped); covers are this body's.
  const { warning, mediaCover } = usePostModeration(actualStatus)
  const resolvedEntry = useResolvedLinkPreviewEntry(actualStatus.id)
  const matchingResolvedPreview =
    resolvedEntry &&
    resolvedEntry.text === actualStatus.text &&
    resolvedEntry.updatedAt >= actualStatus.updatedAt
      ? resolvedEntry.linkPreview
      : null
  const effectiveLinkPreview =
    actualStatus.linkPreview ?? matchingResolvedPreview
  const processedAndCleanedText = cleanClassName(
    getSafeSanitizedHtml(actualStatus.sanitizedHtml, actualStatus.text),
    {
      // Mastodon client contract: when the quote renders structurally (the
      // QuoteCard below renders for every edge state, tombstones included),
      // the in-content "RE: <link>" fallback is redundant and is hidden.
      // With no edge the fallback is the reader's only clue and stays
      // visible.
      hideQuoteInline: Boolean(actualStatus.quote),
      host,
      tags: actualStatus.tags
    }
  )
  const fitnessFile =
    actualStatus.type === StatusType.enum.Note ? actualStatus.fitness : null
  const fitnessProcessingStatus = fitnessFile?.processingStatus ?? 'completed'
  // A file left in `processing` or `pending` long after its worker died or its
  // job was lost (server computes
  // `processingStuck`) is surfaced as a retry instead of an endless spinner.
  const isFitnessStuck = Boolean(fitnessFile?.processingStuck)
  const isFitnessProcessing =
    !isFitnessStuck &&
    (fitnessProcessingStatus === 'pending' ||
      fitnessProcessingStatus === 'processing')
  const isFitnessFailed = fitnessProcessingStatus === 'failed' || isFitnessStuck
  const fitnessRetryVariant: 'failed' | 'stuck' =
    fitnessProcessingStatus === 'failed' ? 'failed' : 'stuck'
  const isFitnessCompleted = fitnessProcessingStatus === 'completed'
  // What is wrong with the route map of an otherwise complete activity. The
  // activity itself is intact — stats, charts, attachments and federation are
  // unaffected — so this is a quiet owner-only retry, not the destructive
  // "Processing failed" banner every viewer sees. The copy differs per kind
  // because the post looks different in each: no map at all, or the previous
  // map still shown because the run that should have replaced it failed. Saying
  // "could not be generated" above a rendered map is how an owner concludes the
  // feature is lying.
  const fitnessMapFailure = isFitnessCompleted
    ? fitnessFile?.mapFailure
    : undefined
  const fitnessMapRetryVariant = fitnessMapFailure
    ? (`map-${fitnessMapFailure}` as const)
    : undefined
  const fitnessDistance = formatFitnessDistance(
    fitnessFile?.totalDistanceMeters
  )
  const fitnessDuration = formatFitnessDuration(
    fitnessFile?.totalDurationSeconds
  )
  const fitnessElevation = formatFitnessElevation(
    fitnessFile?.elevationGainMeters
  )
  const fitnessPaceOrSpeed = getFitnessPaceOrSpeed({
    distanceMeters: fitnessFile?.totalDistanceMeters,
    durationSeconds: fitnessFile?.totalDurationSeconds,
    movingTimeSeconds: fitnessFile?.movingTimeSeconds,
    activityType: fitnessFile?.activityType
  })
  const fitnessSourceUrl = normalizeFitnessSourceUrl(fitnessFile?.sourceUrl)
  // The gear row's name overrides the recorded one, so the Via: line renders
  // whenever EITHER is present — a device the owner renamed to something the
  // brand map cannot resolve would otherwise disappear from the post.
  const fitnessDeviceLabel =
    fitnessFile?.deviceGearName?.trim() ||
    getDeviceDisplayLabel(
      fitnessFile?.deviceName,
      fitnessFile?.deviceManufacturer
    )
  // Gear sits on the card's meta line beside the activity date, on a row of
  // its own, rather than crammed into the Distance cell.
  const fitnessGearName = fitnessFile?.gearName?.trim() || null
  const fitnessActivityLabel = getActivityLabel(
    fitnessFile?.activityType ?? undefined
  )
  // The activity's own start (see Fitness Activity Dates); a file with none
  // falls back to the post's time, as the activity page does.
  const fitnessActivityTime =
    fitnessFile?.activityStartTime ?? actualStatus.createdAt
  // Labeled stat cells for the 4-up grid, in the design's order, dropping any
  // metric the file doesn't provide.
  const fitnessStats = [
    { label: 'Distance', value: fitnessDistance },
    { label: 'Duration', value: fitnessDuration },
    fitnessPaceOrSpeed
      ? { label: fitnessPaceOrSpeed.label, value: fitnessPaceOrSpeed.value }
      : null,
    { label: 'Elevation', value: fitnessElevation }
  ].filter((stat): stat is { label: string; value: string } =>
    Boolean(stat?.value)
  )
  const isOwner =
    Boolean(actualStatus.isLocalActor) &&
    currentActor?.id === actualStatus.actorId
  // The owner's card that was processing or failed says how the wait ended:
  // the progress line or Retry that held focus is gone by then. Mounted from
  // the start, so the change is announced. A card that mounted on a failure
  // already shows it, and its Retry speaks for itself.
  const [ownerWaitedFrom] = useState<'none' | 'waiting' | 'failed'>(() =>
    !fitnessFile || !isOwner || isFitnessCompleted
      ? 'none'
      : isFitnessFailed
        ? 'failed'
        : 'waiting'
  )
  const summary = actualStatus.summary?.trim()

  const { translationLanguage, inlineTranslation } = getPostTranslation(
    actualStatus,
    Boolean(currentActor),
    currentActor?.id
  )
  const statusBody = (
    <>
      <TranslateContent
        statusId={actualStatus.id}
        language={translationLanguage}
        inline={inlineTranslation}
        contentClassName="mt-1 text-sm leading-relaxed break-words markdown-content"
      >
        {collapsible && postLineLimit !== 0 && !summary ? (
          <CollapsibleContent
            className="mt-1 text-sm leading-relaxed break-words"
            contentClassName="markdown-content"
            maxLines={postLineLimit}
          >
            {processedAndCleanedText}
          </CollapsibleContent>
        ) : (
          <div className="mt-1 text-sm leading-relaxed break-words markdown-content">
            {processedAndCleanedText}
          </div>
        )}
      </TranslateContent>
      {fitnessFile ? (
        <div className="mt-2 max-w-full rounded-lg border bg-background p-3 text-xs">
          <div className="flex max-w-full items-start gap-2">
            <Activity
              className="mt-0.5 size-4 shrink-0 text-primary"
              aria-hidden="true"
            />
            {/* The headline is what the activity was and when; the file it
                came from is a muted second line, not the card's title. */}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">
                <span className="sr-only">Fitness activity: </span>
                {fitnessActivityLabel}
              </p>
              <p
                data-testid="fitness-card-meta"
                className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
              >
                <FormattedTime value={fitnessActivityTime} format="dateTime" />
                {fitnessGearName ? (
                  // The "·" moves with the gear when the line wraps.
                  <span className="inline-flex min-w-0 max-w-full items-center gap-x-1.5">
                    <span aria-hidden="true">·</span>
                    <span className="sr-only">Gear: </span>
                    <span className="truncate" title={fitnessGearName}>
                      {fitnessGearName}
                    </span>
                  </span>
                ) : null}
              </p>
              {/* The download is owner-only: `fitnessFile.url` serves the
                  ORIGINAL upload, which still holds the ends a privacy location
                  trims off the route map and the route data, so the endpoint
                  404s for everyone else and a link here would only ever 404.
                  The name stays for every viewer. */}
              {isOwner ? (
                <a
                  href={fitnessFile.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  id={fitnessFileNameId}
                  className="block truncate font-mono text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  title={fitnessFile.fileName}
                >
                  {fitnessFile.fileName}
                </a>
              ) : (
                <span
                  id={fitnessFileNameId}
                  className="block truncate font-mono text-[11px] text-muted-foreground"
                  title={fitnessFile.fileName}
                >
                  {fitnessFile.fileName}
                </span>
              )}
            </div>
            {/* In a feed the finished activity has its own way in, besides
                the small timestamp. */}
            {onOpenStatus && isFitnessCompleted ? (
              <StatusDetailLink
                status={status}
                onOpenStatus={onOpenStatus}
                aria-describedby={fitnessFileNameId}
                className="inline-flex min-h-8 shrink-0 items-center gap-0.5 rounded-sm px-1 -my-1.5 text-xs font-medium text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                View activity
                <ChevronRight
                  aria-hidden="true"
                  className="size-3.5 text-primary"
                />
              </StatusDetailLink>
            ) : null}
            <Badge className="shrink-0 px-2 text-[11px]">
              {fitnessFile.fileType}
            </Badge>
          </div>

          {ownerWaitedFrom !== 'none' ? (
            <p role="status" className="sr-only">
              {/* Named: a feed can hold several of the owner's imports. */}
              {isFitnessCompleted
                ? `Your activity is ready: ${fitnessFile.fileName}`
                : ownerWaitedFrom === 'waiting' && isFitnessFailed
                  ? `${FITNESS_RETRY_COPY[fitnessRetryVariant].title}: ${fitnessFile.fileName}`
                  : ''}
            </p>
          ) : null}

          {isFitnessProcessing ? (
            <FitnessProcessingProgress
              statusId={actualStatus.id}
              initialProcessingStatus={fitnessProcessingStatus}
            />
          ) : null}

          {/* Everyone else gets a quiet line, not an alert: the failure is
              the owner's to fix, and the original file is theirs alone. */}
          {isFitnessFailed && !isOwner ? (
            <p className="mt-2 text-muted-foreground">
              Activity details aren&apos;t available.
            </p>
          ) : null}

          {fitnessMapRetryVariant && isOwner ? (
            <RetryFitnessButton
              statusId={actualStatus.id}
              variant={fitnessMapRetryVariant}
            />
          ) : null}

          {isFitnessCompleted && fitnessStats.length > 0 ? (
            <StatStrip variant="chip" className="mt-2.5">
              {fitnessStats.map((stat) => (
                // `min-w-0` + `truncate`: a quarter-width cell never pushes
                // the grid past the card. The full text stays in `title`.
                <div key={stat.label} className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[11px] text-muted-foreground">
                    {stat.label}
                  </span>
                  <span
                    className="truncate text-sm font-semibold text-foreground"
                    title={stat.value}
                  >
                    {stat.value}
                  </span>
                </div>
              ))}
            </StatStrip>
          ) : null}

          {isFitnessCompleted && fitnessDeviceLabel ? (
            <div className="mt-2 text-[11px] text-muted-foreground">
              Via:{' '}
              <BrandedDeviceLink
                deviceName={fitnessFile.deviceName}
                deviceManufacturer={fitnessFile.deviceManufacturer}
                deviceGearId={fitnessFile.deviceGearId}
                deviceGearName={fitnessFile.deviceGearName}
                isOwner={isOwner}
              />
            </div>
          ) : null}

          {fitnessSourceUrl ? (
            <div className="mt-2">
              <a
                href={fitnessSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                <ExternalLink className="size-3.5 shrink-0" />
                {getFitnessSourceLabel(fitnessSourceUrl)}
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
      {/* The owner's failure is a standalone Alert after the chip, never
          inside its box. */}
      {fitnessFile && isFitnessFailed && isOwner ? (
        <RetryFitnessButton
          statusId={actualStatus.id}
          variant={fitnessRetryVariant}
          className="mt-2"
        />
      ) : null}

      <Poll
        status={actualStatus}
        currentTime={currentTime}
        currentActorId={currentActor?.id}
      />
      <Attachments
        status={actualStatus}
        onMediaSelected={onShowAttachment}
        cover={mediaCover}
        prioritizeMedia={prioritizeMedia}
      />
      {/* The link card yields to any richer representation of what the post is
          about — media, a quoted post, or a fitness activity — rather than
          stacking a second block under it. This is the display rule Mastodon
          applies; the card is still stored and still served over the API, so a
          client is free to decide otherwise.
          The fitness clause reads `fitnessFile`, the same value the chip above
          is gated on, rather than `actualStatus.fitness` — so it yields only
          when a chip is actually on screen to yield to, instead of to the mere
          presence of a fitness row. The media clause asks the same question of
          the attachments for the same reason: `Attachments` skips anything
          `Media` renders as nothing, so a bare `.length` would yield the card
          to a PDF that puts no block on screen to yield to. */}
      {effectiveLinkPreview &&
      !actualStatus.quote &&
      !fitnessFile &&
      !actualStatus.attachments.some(isRenderableAttachment) ? (
        <LinkPreviewCard linkPreview={effectiveLinkPreview} />
      ) : null}
      {actualStatus.quote ? (
        <QuoteCard quote={actualStatus.quote} currentTime={currentTime} />
      ) : null}
    </>
  )

  const content = summary ? (
    <ContentWarning summary={summary} tags={actualStatus.tags}>
      {statusBody}
    </ContentWarning>
  ) : (
    statusBody
  )
  // A label's warning holds the whole post, the author's own warning included.
  return warning ? (
    <ContentWarning summary={warning.label} labeledBy={warning.labeledBy}>
      {content}
    </ContentWarning>
  ) : (
    content
  )
}
