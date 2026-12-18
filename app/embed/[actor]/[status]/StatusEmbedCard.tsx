import { ArrowRight, Heart, MessageCircle, Repeat2 } from 'lucide-react'
import { FC } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'
import { StatCell } from '@/lib/components/surface/StatCell'
import {
  StatStrip,
  type StatStripColumns
} from '@/lib/components/surface/StatStrip'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import type { StatusEmbed } from '@/lib/services/embed/statusEmbed'
import {
  isFitnessAttachment,
  isVisualAttachment
} from '@/lib/types/domain/attachment'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { getFitnessHeadlineStats } from '@/lib/utils/fitness'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'
import { withVersion } from '@/lib/utils/version'

import { EmbedHeightReporter } from './EmbedHeightReporter'
import { renderEmbedContent } from './embedContent'

export const STATUS_EMBED_CARD_ID = 'status-embed'

export interface EmbedMedia {
  url: string
  alt: string
  /** How many more pictures the post has, shown as "+N". */
  more: number
}

/**
 * The one picture the card shows: the post's first image, which for a fitness
 * post with a route map is that map (hydration puts it first), or a video's
 * poster. A video without a poster shows nothing. Fitness files and other
 * non-visual attachments are skipped.
 */
export const pickEmbedMedia = (
  status: StatusNote | StatusPoll
): EmbedMedia | null => {
  const visual = status.attachments.filter(
    (attachment) =>
      isVisualAttachment(attachment) && !isFitnessAttachment(attachment)
  )
  const first = visual[0]
  if (!first) return null
  const url = first.mediaType.startsWith('image')
    ? first.url
    : first.thumbnailUrl
  if (!url) return null
  return { url, alt: first.name ?? '', more: visual.length - 1 }
}

const pluralNoun = (count: number, noun: string) =>
  count === 1 ? noun : `${noun}s`

const COUNT_ITEMS = [
  { key: 'replies', icon: MessageCircle, noun: 'reply', plural: 'replies' },
  { key: 'reposts', icon: Repeat2, noun: 'repost', plural: 'reposts' },
  { key: 'likes', icon: Heart, noun: 'like', plural: 'likes' }
] as const

const FOCUS_CLASS =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
const LINK_CLASS = `rounded-sm ${FOCUS_CLASS}`

interface Props {
  embed: StatusEmbed
}

/**
 * The compact card `/embed/@user/<id>` renders for a third-party page: the
 * author, the post text (only the warning, behind a content warning), one
 * picture or route map, a fitness post's headline figures, the counts and the
 * date, and a link back to the post. Every link opens a new tab: the card
 * lives in someone else's page.
 */
export const StatusEmbedCard: FC<Props> = ({ embed }) => {
  const { status, author, links, counts } = embed
  const host = new URL(links.statusUrl).host
  const origin = new URL(links.statusUrl).origin
  const profileUrl = `${origin}/@${encodeURIComponent(author.username)}`
  const name = author.name || author.username
  const handle = `@${author.username}@${author.domain}`
  const summary = status.summary?.trim()
  const media = summary || status.sensitive ? null : pickEmbedMedia(status)
  const fitness =
    status.type === StatusType.enum.Note ? status.fitness : undefined
  const fitnessStats =
    !summary &&
    fitness &&
    (fitness.processingStatus ?? 'completed') === 'completed' &&
    !fitness.processingStuck
      ? getFitnessHeadlineStats(fitness)
      : []

  return (
    <article
      id={STATUS_EMBED_CARD_ID}
      aria-label={`Post by ${name}`}
      className="rounded-lg border bg-background p-4 text-foreground"
    >
      <EmbedHeightReporter targetId={STATUS_EMBED_CARD_ID} />
      <header className="flex items-start gap-3">
        <a
          href={profileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`flex min-w-0 flex-1 items-center gap-3 ${LINK_CLASS}`}
        >
          <Avatar aria-hidden="true" className="size-10">
            {author.iconUrl ? (
              <AvatarImage src={author.iconUrl} alt="" />
            ) : null}
            <AvatarFallback>{name.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold">{name}</span>
            <span className="truncate text-sm text-muted-foreground">
              {handle}
            </span>
          </span>
        </a>
        <a
          href={links.statusUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`shrink-0 ${LINK_CLASS}`}
        >
          <img
            src={withVersion('/icon-192.png')}
            alt={`Open on ${host}`}
            width={22}
            height={22}
            className="size-[22px]"
          />
        </a>
      </header>

      {summary ? (
        <p className="mt-3 text-sm leading-relaxed break-words">
          <span className="font-semibold">Content warning: </span>
          {summary}{' '}
          <a
            href={links.statusUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`font-medium text-primary-text hover:underline ${LINK_CLASS}`}
          >
            Show on {host}
          </a>
        </p>
      ) : (
        <div className="mt-3 text-sm leading-relaxed break-words markdown-content">
          {renderEmbedContent(
            getSafeSanitizedHtml(status.sanitizedHtml, status.text),
            origin
          )}
        </div>
      )}

      {media ? (
        <a
          href={links.statusUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`relative mt-3 block overflow-hidden border ${FOCUS_CLASS}`}
        >
          <img
            src={media.url}
            alt={media.alt}
            loading="lazy"
            className="block max-h-80 w-full object-cover"
          />
          {media.more > 0 ? (
            <span className="absolute right-2 bottom-2 bg-foreground/75 px-2 py-0.5 font-mono text-xs text-background">
              +{media.more} {pluralNoun(media.more, 'photo')}
            </span>
          ) : null}
        </a>
      ) : null}

      {fitnessStats.length > 0 ? (
        <StatStrip
          className="mt-3"
          columns={fitnessStats.length as StatStripColumns}
          data-testid="embed-fitness-stats"
        >
          {fitnessStats.map((stat) => (
            <StatCell key={stat.label} label={stat.label} value={stat.value} />
          ))}
        </StatStrip>
      ) : null}

      <footer className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-3 text-sm text-muted-foreground">
        <FormattedTime value={status.createdAt} format="date" />
        {COUNT_ITEMS.map(({ key, icon: Icon, noun, plural }) => {
          const count = counts[key]
          const label = count === 1 ? noun : plural
          return (
            <span
              key={key}
              className="inline-flex items-center gap-1"
              title={`${count} ${label}`}
            >
              <Icon className="size-4" aria-hidden="true" />
              <span className="font-mono tabular-nums">{count}</span>
              <span className="sr-only">{label}</span>
            </span>
          )
        })}
        <a
          href={links.statusUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`ml-auto inline-flex items-center gap-1 font-medium text-primary-text hover:underline ${LINK_CLASS}`}
        >
          View on {host}
          <ArrowRight className="size-4" aria-hidden="true" />
        </a>
      </footer>
    </article>
  )
}
