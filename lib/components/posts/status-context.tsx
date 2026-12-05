'use client'

import { CornerDownRight } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { usePostModeration } from '@/lib/components/preferences/PostModerationContext'
import { TimelineParentPreview } from '@/lib/types/domain/timeline'
import { cn } from '@/lib/utils'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'
import { renderInlineSnippet } from '@/lib/utils/text/renderInlineSnippet'

export interface StatusContextIndicatorProps {
  parentPreview?: TimelineParentPreview | null
  isReply?: boolean
  className?: string
  host: string
}

export const StatusContextIndicator: FC<StatusContextIndicatorProps> = ({
  parentPreview,
  isReply,
  className,
  host
}) => {
  const moderation = usePostModeration(
    parentPreview
      ? {
          actorId: parentPreview.actor.id,
          sensitive: parentPreview.isSensitive,
          blueskyLabels: parentPreview.blueskyLabels
        }
      : { actorId: '' }
  )

  // Case 1: Known parent preview with permitted context
  if (parentPreview && !moderation.hidden) {
    const actor = parentPreview.actor
    const displayName = actor.name || actor.username
    const handle = actor.domain
      ? `@${actor.username}@${actor.domain}`
      : `@${actor.username}`
    const accessibleLabel = `Reply to @${actor.username}`

    const cwLabel =
      moderation.warning?.label ||
      parentPreview.spoilerText ||
      (parentPreview.isSensitive ? 'Sensitive content' : null)
    const hasCw = Boolean(cwLabel)
    const rawSnippet = parentPreview.text || parentPreview.contentHtml || ''
    const snippetHtml =
      hasCw || !rawSnippet
        ? ''
        : processStatusTextContent(
            host,
            rawSnippet,
            parentPreview.tags ?? [],
            Boolean(parentPreview.isLocalActor)
          )
    const snippet = snippetHtml ? renderInlineSnippet(snippetHtml) : null

    const content = (
      <div
        className={cn(
          'flex min-w-0 max-w-full items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60 ml-12 mb-1',
          className
        )}
        aria-label={accessibleLabel}
      >
        <CornerDownRight
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        {actor.avatarUrl ? (
          <img
            src={actor.avatarUrl}
            alt=""
            className="size-4 shrink-0 rounded-full object-cover"
          />
        ) : (
          <div className="size-4 shrink-0 rounded-full bg-muted-foreground/20" />
        )}
        <span className="shrink-0 font-medium text-foreground truncate max-w-[120px]">
          {displayName}
        </span>
        <span className="shrink-0 text-muted-foreground/80 truncate max-w-[140px]">
          {handle}
        </span>
        {cwLabel ? (
          <span className="shrink-0 rounded-sm border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning-text">
            CW: {cwLabel}
          </span>
        ) : snippet ? (
          <span className="truncate text-muted-foreground/70">· {snippet}</span>
        ) : null}
      </div>
    )

    if (parentPreview.url) {
      return (
        <Link
          href={parentPreview.url}
          prefetch={false}
          onClick={(e) => e.stopPropagation()}
          className="inline-block max-w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-md"
        >
          {content}
        </Link>
      )
    }

    return content
  }

  // Case 2: Reply target exists, but parent context is not available, unknown,
  // or hidden by the viewer's Bluesky label settings.
  if (isReply || parentPreview) {
    return (
      <div
        className={cn(
          'flex items-center gap-1.5 text-xs text-muted-foreground ml-12 mb-1',
          className
        )}
        aria-label="In reply to a post"
      >
        <CornerDownRight className="size-3.5 shrink-0" aria-hidden="true" />
        <span>In reply to a post</span>
      </div>
    )
  }

  return null
}
