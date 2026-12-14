'use client'

import { formatDistance } from 'date-fns/formatDistance'
import { ArrowUpRight, ExternalLink } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { useDisplayTimeZone } from '@/lib/components/formatted-time'
import { badgeVariants } from '@/lib/components/ui/badge'
import type { Status } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import {
  formatCompactRelativeTime,
  formatDateTime,
  toDateTimeAttribute
} from '@/lib/utils/formatDate'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import { ActorInfo } from './actor'
import { CrosspostFailedChip } from './crosspost-failed-chip'
import { StatusDetailLink } from './status-detail-link'

interface PostHeaderProps {
  status: Status
  currentTime: number
  onOpenStatus?: (status: Status) => void
  /**
   * The last post of a combined run. The header then shows the span the run
   * covers ("16m – 10m", first to last) in place of one post's time (not
   * when `focused`, which shows the first post's full date); the timestamp
   * still opens `status`, the first post.
   */
  lastStatus?: Status
  /**
   * The post a page is about (the status detail), rather than a row in a feed
   * or a thread. Its header row is centred on the avatar, as the design
   * system's Status detail board draws it, where a feed row aligns the header
   * to the avatar's top edge. It also shows the full date and time
   * ("12 Dec 2026, 09:22") where a feed row shows "2h".
   */
  focused?: boolean
}

const timestampClassName =
  'text-muted-foreground text-xs whitespace-nowrap font-mono tabular-nums'

/**
 * The grey chip that opens the other half of a post and its Bluesky copy: the
 * page here when it has one, otherwise the post where it lives. It repeats per
 * feed row, so the link does not prefetch.
 */
const PairChip: FC<{ label: string; path: string | null; url: string }> = ({
  label,
  path,
  url
}) => {
  const className = badgeVariants({
    className:
      'hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
  })
  const content = (
    <>
      {label}
      <ArrowUpRight aria-hidden="true" className="size-3" />
    </>
  )
  return path ? (
    <Link
      href={path}
      prefetch={false}
      className={className}
      onClick={(e) => e.stopPropagation()}
    >
      {content}
    </Link>
  ) : (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={(e) => e.stopPropagation()}
    >
      {content}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

/** The author, time and "open original" link line above a post's content. */
export const PostHeader: FC<PostHeaderProps> = ({
  status,
  currentTime,
  onOpenStatus,
  lastStatus,
  focused
}) => {
  const actualStatus = getActualStatus(status)
  // The full date, in the viewer's zone once hydrated (UTC until then, so the
  // server and the hydrating render agree).
  const timeZone = useDisplayTimeZone()
  const fullCreatedAt = formatDateTime(actualStatus.createdAt, { timeZone })
  const externalStatusUrl = actualStatus.url || actualStatus.id
  const showExternalLink =
    !actualStatus.isLocalActor && Boolean(externalStatusUrl)
  // The header shows the compact form ("35m", "2h", "3d"); the accessible name
  // of the timestamp link keeps the spelled-out distance, which a screen
  // reader says better than "35m".
  const relativeCreatedAt = formatDistance(actualStatus.createdAt, currentTime)
  const compactCreatedAt = formatCompactRelativeTime(
    actualStatus.createdAt,
    currentTime
  )
  const lastActual = lastStatus ? getActualStatus(lastStatus) : null
  const compactLastCreatedAt = lastActual
    ? formatCompactRelativeTime(lastActual.createdAt, currentTime)
    : null
  // A run inside one bucket ("6h – 6h") reads as a single time.
  const compactLabel =
    compactLastCreatedAt && compactLastCreatedAt !== compactCreatedAt
      ? `${compactCreatedAt} – ${compactLastCreatedAt}`
      : compactCreatedAt
  // The opened post reads its date in full, even at the head of a run (each
  // later part shows its own time); a feed row and a run in a feed keep "2h",
  // with the full date as the time's tooltip.
  const showFullDate = Boolean(focused)
  const timeProps = {
    dateTime: toDateTimeAttribute(actualStatus.createdAt),
    title: showFullDate ? undefined : fullCreatedAt
  }
  const visibleTime = showFullDate ? fullCreatedAt : compactLabel
  const spokenSpan =
    lastActual && !showFullDate
      ? `, last post ${formatDistance(lastActual.createdAt, currentTime)} ago`
      : ''
  const actorName = actualStatus.actor
    ? actualStatus.actor.name || actualStatus.actor.username
    : null
  // The opened post speaks the full date it shows, then the distance.
  const spokenPosted = showFullDate
    ? `${fullCreatedAt}, ${relativeCreatedAt} ago`
    : `${relativeCreatedAt} ago`
  const openStatusLabel = actorName
    ? `Open post by ${actorName}, posted ${spokenPosted}${spokenSpan}`
    : `Open post, posted ${spokenPosted}${spokenSpan}`

  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-sm',
        // 10px = half of the 40px avatar minus half of this 20px row,
        // so the name line sits on the avatar's centre.
        focused && 'mt-2.5'
      )}
    >
      <ActorInfo
        actor={actualStatus.actor}
        actorId={actualStatus.actorId}
        statusUrl={actualStatus.url}
        bluesky={actualStatus.network === 'bluesky'}
        // When the header wraps, the timestamp link's 32px box
        // reaches 6px up over the author link and, being later in the
        // DOM, would win the hit test there. A positioned element
        // paints above an unpositioned one without creating a stacking
        // context, so the whole link stays clickable.
        className="relative"
      />
      {/* The dot, the time and the open-original icon wrap together, so the
          icon never lands alone on a line of its own. */}
      <span className="inline-flex items-center gap-x-1 whitespace-nowrap">
        <span className="text-muted-foreground">·</span>
        {onOpenStatus ? (
          <StatusDetailLink
            status={status}
            onOpenStatus={onOpenStatus}
            // `min-h-8` keeps the 32px tap target; the `-my-2` cancels what
            // that adds to the layout (32 - 16 of text, split over the two
            // sides), so the link no longer stretches the 20px header row and
            // the body text starts where the design draws it.
            className={`${timestampClassName} -mx-1 -my-2 inline-flex min-h-8 items-center rounded-sm px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
            aria-label={openStatusLabel}
          >
            <time {...timeProps}>{visibleTime}</time>
          </StatusDetailLink>
        ) : (
          // No button name to carry the long form here, so it rides along
          // as visually hidden text and the compact form is hidden from
          // assistive tech: a reader says "35 minutes ago", not "35m".
          // Both come from the same `currentTime`, so the server and the
          // browser render the same text.
          <time {...timeProps} className={timestampClassName}>
            {showFullDate ? (
              // The full date reads well aloud, so it stays in the tree.
              <>
                <span>{visibleTime}</span>
                <span className="sr-only">{`, ${relativeCreatedAt} ago`}</span>
              </>
            ) : (
              <>
                <span aria-hidden="true">{visibleTime}</span>
                <span className="sr-only">{`${relativeCreatedAt} ago${spokenSpan}`}</span>
              </>
            )}
          </time>
        )}
        {/* Before the chips, so a wide chip wraps alone and the icon stays
          beside the time. A 32px hit box (40px under touch) that does not
          grow the row. */}
        {showExternalLink && (
          <a
            href={externalStatusUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="-my-2 inline-flex size-8 items-center pointer-coarse:-my-3 pointer-coarse:size-10 justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            aria-label="Open original post"
            title="Open original post"
          >
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </span>
      {actualStatus.blueskyCopy && (
        <PairChip
          label="Also on Bluesky"
          path={actualStatus.blueskyCopy.path}
          url={actualStatus.blueskyCopy.url}
        />
      )}
      {actualStatus.blueskyCrosspost &&
      actualStatus.blueskyCrosspost.state !== 'posted' &&
      !actualStatus.blueskyCopy ? (
        <CrosspostFailedChip
          key={`${actualStatus.id}-${actualStatus.blueskyCrosspost.state}`}
          statusId={actualStatus.id}
          crosspost={actualStatus.blueskyCrosspost}
        />
      ) : null}
      {actualStatus.fediverseCopy && (
        <PairChip
          label="Also on the fediverse"
          path={actualStatus.fediverseCopy.path}
          url={actualStatus.fediverseCopy.url}
        />
      )}
    </div>
  )
}
