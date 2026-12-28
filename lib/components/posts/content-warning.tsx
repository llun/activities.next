'use client'

import { AlertTriangle } from 'lucide-react'
import { FC, ReactNode, useId, useState } from 'react'

import { CustomEmojiText } from '@/lib/components/actors/ActorDisplayName'
import type { ActorEmojiTag } from '@/lib/types/domain/actor'
import type { Tag } from '@/lib/types/domain/tag'
import { cn } from '@/lib/utils'

interface Props {
  children: ReactNode
  summary: string
  // Who set the label this warning stands for (a Bluesky label's warning).
  labeledBy?: string
  defaultOpen?: boolean
  /**
   * Controlled open state, for a page where something outside this card (the
   * activity page's route map) follows whether the content is shown.
   */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  tags?:
    | (
        | Pick<Tag, 'type' | 'name' | 'value'>
        | ActorEmojiTag
        | { type: string; name: string; value: string }
      )[]
    | null
}

export const ContentWarning: FC<Props> = ({
  children,
  summary,
  labeledBy,
  defaultOpen = false,
  open,
  onOpenChange,
  className,
  tags
}) => {
  const [ownExpanded, setOwnExpanded] = useState(defaultOpen)
  const isExpanded = open ?? ownExpanded
  const setIsExpanded = (next: boolean) => {
    if (open === undefined) setOwnExpanded(next)
    onOpenChange?.(next)
  }
  const contentId = useId()

  return (
    <div
      className={cn(
        'mt-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 [--post-media-bleed-left:0.75rem] [--post-media-bleed-right:0.75rem]',
        className
      )}
    >
      <button
        type="button"
        className="flex w-full cursor-pointer items-center justify-between gap-3 text-left"
        onClick={(event) => {
          event.stopPropagation()
          setIsExpanded(!isExpanded)
        }}
        aria-expanded={isExpanded}
        aria-controls={isExpanded ? contentId : undefined}
        aria-label={isExpanded ? 'Hide content' : 'Show content'}
      >
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangle className="size-4 shrink-0 text-muted-foreground" />
          <span
            data-content-warning=""
            className="break-words text-sm font-medium"
          >
            Sensitive content — <CustomEmojiText text={summary} tags={tags} />
            {labeledBy ? (
              <span className="font-normal text-muted-foreground">
                {' '}
                · labeled by {labeledBy}
              </span>
            ) : null}
          </span>
        </div>
        <span
          className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-input bg-secondary px-3 text-sm font-medium text-secondary-foreground shadow-[inset_0_-2px_0_var(--control-edge)]"
          aria-hidden="true"
        >
          {isExpanded ? 'Hide' : 'Show'}
        </span>
      </button>
      {isExpanded ? (
        <div id={contentId} className="mt-2">
          {children}
        </div>
      ) : null}
    </div>
  )
}
