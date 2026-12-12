import { Activity, Download } from 'lucide-react'
import { FC, MouseEvent } from 'react'

import { Media } from '@/lib/components/posts/media'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import type { Attachment } from '@/lib/types/domain/attachment'
import {
  isFitnessAttachment,
  isVisualAttachment
} from '@/lib/types/domain/attachmentHelpers'
import type { Status } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import {
  formatFitnessDistance,
  formatFitnessDuration,
  formatFitnessElevation
} from '@/lib/utils/fitness'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

import { useMessageTimeFormat } from './useMessageTimeFormat'

// Keep the date-fns pattern and the Intl options naming the same fields;
// order and separators follow the reader's locale by design.
const TIME_PATTERN = 'h:mm a'
const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit'
}

const getInitial = (value: string) => {
  const trimmed = value.trim()
  // Spread to a code-point array so a leading emoji/surrogate pair isn't split.
  return trimmed ? [...trimmed][0].toUpperCase() : '?'
}

interface MessageBubbleProps {
  host: string
  status: Status
  isOwn: boolean
  onShowAttachment: (attachments: Attachment[], index: number) => void
}

/**
 * The fitness attachment card in a DM. Rendered as a link only for the sender,
 * because `GET /api/v1/fitness-files/:id` serves the original upload and is
 * owner-only; a recipient gets the identical card without the anchor, so it
 * keeps its shape and stats and simply cannot be clicked.
 */
const FitnessBubbleCard: FC<{
  href?: string
  isOwn: boolean
  children: React.ReactNode
}> = ({ href, isOwn, children }) => {
  const className = cn(
    'flex max-w-full items-center gap-3 rounded-2xl border px-3 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
    isOwn
      ? 'border-transparent bg-primary-fill text-primary-foreground hover:bg-primary-fill-hover'
      : 'bg-muted text-foreground'
  )

  if (!href) {
    return <div className={className}>{children}</div>
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
    </a>
  )
}

export const MessageBubble: FC<MessageBubbleProps> = ({
  host,
  status,
  isOwn,
  onShowAttachment
}) => {
  const formatTime = useMessageTimeFormat(TIME_PATTERN, TIME_FORMAT)
  const actualStatus = getActualStatus(status)
  const actor = actualStatus.actor
  const authorName = actor?.name || actor?.username || ''
  const mediaAttachments = actualStatus.attachments.filter(isVisualAttachment)
  // Anything that is neither inline visual media nor the parsed fitness file
  // (e.g. audio, PDFs, generic documents) still needs to surface so it isn't
  // silently dropped from the bubble.
  const otherAttachments = actualStatus.attachments.filter(
    (attachment) =>
      !isVisualAttachment(attachment) && !isFitnessAttachment(attachment)
  )
  const fitnessFile = actualStatus.fitness
  const hasText = htmlToPlainText(actualStatus.text ?? '').trim().length > 0
  const processedText = hasText
    ? cleanClassName(
        getSafeSanitizedHtml(actualStatus.sanitizedHtml, actualStatus.text),
        {
          host,
          tags: actualStatus.tags
        }
      )
    : null
  const time = formatTime(actualStatus.createdAt)

  const fitnessMeta = fitnessFile
    ? [
        formatFitnessDistance(fitnessFile.totalDistanceMeters),
        formatFitnessDuration(fitnessFile.totalDurationSeconds),
        formatFitnessElevation(fitnessFile.elevationGainMeters)
      ]
        .filter((value): value is string => Boolean(value))
        .join(' · ')
    : ''
  const fitnessLabel = fitnessFile
    ? [fitnessFile.fileType.toUpperCase(), fitnessMeta]
        .filter(Boolean)
        .join(' · ')
    : ''

  const handleMediaClick = (index: number) => (event: MouseEvent) => {
    event.stopPropagation()
    onShowAttachment(mediaAttachments, index)
  }

  return (
    <div
      className={cn(
        'flex items-end gap-2',
        isOwn ? 'justify-end' : 'justify-start'
      )}
    >
      {!isOwn && (
        <Avatar className="size-7 shrink-0">
          {actor?.iconUrl && <AvatarImage src={actor.iconUrl} alt="" />}
          <AvatarFallback>{getInitial(authorName)}</AvatarFallback>
        </Avatar>
      )}
      <div
        className={cn(
          'flex max-w-[78%] flex-col gap-1',
          isOwn ? 'items-end' : 'items-start'
        )}
      >
        {mediaAttachments.length === 1 ? (
          <button
            type="button"
            onClick={handleMediaClick(0)}
            className="block overflow-hidden rounded-2xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Media
              className="block max-h-72 w-full object-cover"
              attachment={mediaAttachments[0]}
            />
          </button>
        ) : mediaAttachments.length > 1 ? (
          <div className="grid w-full max-w-80 grid-cols-2 gap-[3px] overflow-hidden rounded-2xl border">
            {mediaAttachments.map((attachment, index) => (
              <button
                key={attachment.id}
                type="button"
                onClick={handleMediaClick(index)}
                className="block h-32 overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
              >
                <Media
                  className="h-full w-full object-cover"
                  attachment={attachment}
                />
              </button>
            ))}
          </div>
        ) : null}

        {/* Only the sender may download: the card links the ORIGINAL upload,
            which still holds the ends a privacy location trims off the route map
            and the route data, and `GET /api/v1/fitness-files/:id` is owner-only.
            A recipient keeps the card — name, type and stats — without the link
            or the download affordance, which would only 404. */}
        {fitnessFile && (
          <FitnessBubbleCard
            href={isOwn ? fitnessFile.url : undefined}
            isOwn={isOwn}
          >
            <span
              className={cn(
                'flex size-10 shrink-0 items-center justify-center rounded-lg',
                isOwn
                  ? 'bg-primary-foreground/20 text-primary-foreground'
                  : 'bg-primary/10 text-primary'
              )}
            >
              <Activity className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">
                {fitnessFile.fileName}
              </span>
              {fitnessLabel && (
                <span
                  className={cn(
                    'block truncate text-xs',
                    // Full white: 80 % white is 3.6:1 on the fill.
                    isOwn ? 'text-primary-foreground' : 'text-muted-foreground'
                  )}
                >
                  {fitnessLabel}
                </span>
              )}
            </span>
            {isOwn ? (
              <Download className="ml-1 size-4 shrink-0 text-primary-foreground/90" />
            ) : null}
          </FitnessBubbleCard>
        )}

        {otherAttachments.map((attachment) =>
          attachment.mediaType.startsWith('audio') ? (
            <Media
              key={attachment.id}
              className="w-full max-w-80"
              attachment={attachment}
            />
          ) : (
            <a
              key={attachment.id}
              href={attachment.url}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                'flex max-w-full items-center gap-2 rounded-2xl border px-3 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                isOwn
                  ? 'border-transparent bg-primary-fill text-primary-foreground hover:bg-primary-fill-hover'
                  : 'bg-muted text-foreground hover:bg-muted/70'
              )}
            >
              <Download className="size-4 shrink-0" />
              <span className="truncate">
                {attachment.name || 'Attachment'}
              </span>
            </a>
          )
        )}

        {processedText && (
          <div
            className={cn(
              'markdown-content max-w-full overflow-hidden break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed',
              isOwn
                ? 'on-primary rounded-br-md bg-primary-fill text-primary-foreground'
                : 'rounded-bl-md bg-muted text-foreground'
            )}
          >
            {processedText}
          </div>
        )}

        <div className="px-1 text-[11px] text-muted-foreground">{time}</div>
      </div>
    </div>
  )
}
