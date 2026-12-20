'use client'

import { formatDistance } from 'date-fns/formatDistance'
import { Quote } from 'lucide-react'
import Link from 'next/link'
import { FC, useEffect, useState } from 'react'

import { getStatusById } from '@/lib/client'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import { CustomEmojiText } from '@/lib/components/actors/ActorDisplayName'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import type { QuoteState, StatusQuote } from '@/lib/types/domain/status'
import type { Status as MastodonStatus } from '@/lib/types/mastodon/status'
import { cn } from '@/lib/utils'
import { formatCompactRelativeTime } from '@/lib/utils/formatDate'
import { getMastodonStatusDetailPath } from '@/lib/utils/getMastodonStatusDetailPath'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

interface Props {
  quote: StatusQuote
  // Epoch ms from the server (hydration rule: never Date.now() in client render).
  currentTime: number
  className?: string
}

// Non-accepted edges never embed content; render a state-specific tombstone.
const TOMBSTONE_TEXT: Record<Exclude<QuoteState, 'accepted'>, string> = {
  pending: 'Quote pending approval',
  rejected: 'This quote was declined',
  revoked: 'This quote was withdrawn',
  deleted: 'The quoted post is no longer available'
}

const Tombstone: FC<{ text: string; className?: string }> = ({
  text,
  className
}) => (
  <div
    className={cn(
      'mt-2 flex items-center gap-2 rounded-xl border border-dashed border-border/60 bg-muted/20 px-3 py-2 text-sm text-muted-foreground italic',
      className
    )}
  >
    <Quote className="size-4 shrink-0" />
    <span>{text}</span>
  </div>
)

// Embedded card for a quoted post. For an `accepted` edge it lazily fetches the
// quoted status (the API 404s when the viewer may not see it, so unreadable
// quotes fall back to the unavailable tombstone rather than leaking content).
// Depth is bounded at 1: the fetched quoted status is rendered as a compact
// plain-text preview, never with its own nested quote card.
export const QuoteCard: FC<Props> = ({ quote, currentTime, className }) => {
  const [quotedStatus, setQuotedStatus] = useState<MastodonStatus | null>(null)
  const [loaded, setLoaded] = useState(false)
  // The viewer's label settings for a quoted Bluesky post, as in a feed: a
  // post they hide is not fetched, one they are warned about shows the
  // warning instead of its text.
  const { hidden, warning } = usePostModeration({
    actorId: quote.quotedActorId ?? '',
    sensitive: false,
    blueskyLabels: quote.quotedBlueskyLabels
  })

  useEffect(() => {
    if (quote.state !== 'accepted' || hidden) return
    let active = true
    setLoaded(false)
    getStatusById(quote.quotedStatusId)
      .then((status) => {
        if (!active) return
        setQuotedStatus(status)
        setLoaded(true)
      })
      .catch(() => {
        // A rejected fetch (offline, aborted, bad body) falls back to the
        // unavailable tombstone instead of sticking on the loading state.
        if (!active) return
        setQuotedStatus(null)
        setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [quote.state, quote.quotedStatusId, hidden])

  if (quote.state !== 'accepted') {
    return (
      <Tombstone text={TOMBSTONE_TEXT[quote.state]} className={className} />
    )
  }

  if (hidden) {
    return (
      <Tombstone text="This quoted post is unavailable" className={className} />
    )
  }

  if (!loaded) {
    return (
      // Not a live region: a feed can hold several quote cards, and each
      // announcing itself would break "one status per screen".
      <div
        className={cn(
          'mt-2 rounded-lg border border-border/60 bg-muted/10 px-3 py-3',
          className
        )}
        aria-busy="true"
      >
        <span className="sr-only">Loading quoted post</span>
        <SkeletonBar className="h-4 w-2/3" />
      </div>
    )
  }

  if (!quotedStatus) {
    return (
      <Tombstone text="This quoted post is unavailable" className={className} />
    )
  }

  const account = quotedStatus.account
  const preview = htmlToPlainText(quotedStatus.content)
  // Compact in sight ("2h"), spelled out for a screen reader, as in the
  // post header; both come from `currentTime`, so server and browser agree.
  const createdAt = new Date(quotedStatus.created_at)
  const compactTime = formatCompactRelativeTime(createdAt, currentTime)
  const spokenTime = `${formatDistance(createdAt, currentTime)} ago`

  const serviceUrl = getMastodonStatusDetailPath(
    quotedStatus,
    quote.quotedStatusId
  )

  return (
    <Link
      href={serviceUrl}
      prefetch={false}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'mt-2 block overflow-hidden rounded-xl border border-border/60 border-l-4 border-l-primary/40 bg-muted/20 px-3 py-2 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <Avatar className="size-5 shrink-0">
          <AvatarImage src={account.avatar} alt="" />
          <AvatarFallback>
            {(account.display_name || account.username || '?')
              .charAt(0)
              .toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <span className="shrink-0 max-w-full truncate font-medium text-foreground">
          <CustomEmojiText
            text={account.display_name || account.username}
            emojis={account.emojis}
          />
        </span>
        <AccountHandle handle={account.acct} className="min-w-0 flex-1" />
        <span aria-hidden className="shrink-0">
          ·
        </span>
        <time
          dateTime={quotedStatus.created_at}
          className="shrink-0 font-mono tabular-nums"
        >
          <span aria-hidden="true">{compactTime}</span>
          <span className="sr-only">{spokenTime}</span>
        </time>
      </div>
      <div className="mt-1 line-clamp-3 text-sm text-foreground/90 break-words">
        {warning ? (
          <span className="italic text-muted-foreground">
            {/* Bluesky's own `!warn` is already named "Content warning". */}
            {warning.label === 'Content warning'
              ? warning.label
              : `Content warning: ${warning.label}`}
          </span>
        ) : (
          preview || (
            <span className="italic text-muted-foreground">
              No content preview
            </span>
          )
        )}
      </div>
    </Link>
  )
}
