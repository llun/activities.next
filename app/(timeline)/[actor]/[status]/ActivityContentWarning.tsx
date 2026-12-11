'use client'

import { MapPinOff } from 'lucide-react'
import { FC, ReactNode, useState } from 'react'

import { ContentWarning } from '@/lib/components/posts/content-warning'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import type { StatusNote } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'

/**
 * The warnings an activity's content waits behind, as in the feed: a
 * moderation label's warning holds the author's own, and each opens on its
 * own. On the activity page they hide the caption, the photos, the quoted
 * post and the route map (a route can show where someone lives or was hurt);
 * the figures and charts stay visible.
 */
export interface ActivityContentWarnings {
  label: { label: string; labeledBy: string } | null
  summary: string | null
  labelOpen: boolean
  summaryOpen: boolean
  setLabelOpen: (open: boolean) => void
  setSummaryOpen: (open: boolean) => void
  /** Some warning is still closed: the route map waits too. */
  contentHidden: boolean
}

type OpenState = { statusId: string; label: boolean; summary: boolean }

export const useActivityContentWarnings = (
  status: StatusNote
): ActivityContentWarnings => {
  const { warning: label } = usePostModeration(status)
  const summary = status.summary?.trim() || null
  const [open, setOpen] = useState<OpenState>({
    statusId: status.id,
    label: false,
    summary: false
  })
  // Another post on the same mounted page starts closed again.
  const current =
    open.statusId === status.id
      ? open
      : { statusId: status.id, label: false, summary: false }
  const labelOpen = Boolean(label) && current.label
  const summaryOpen = Boolean(summary) && current.summary
  return {
    label,
    summary,
    labelOpen,
    summaryOpen,
    setLabelOpen: (next) => setOpen({ ...current, label: next }),
    setSummaryOpen: (next) => setOpen({ ...current, summary: next }),
    contentHidden:
      (Boolean(label) && !labelOpen) || (summary !== null && !summaryOpen)
  }
}

/** The caption and what goes with it, behind the post's warnings. */
export const ActivityContentWarning: FC<{
  warnings: ActivityContentWarnings
  tags: StatusNote['tags']
  children: ReactNode
}> = ({ warnings, tags, children }) => {
  const content = warnings.summary ? (
    <ContentWarning
      className="mt-3"
      summary={warnings.summary}
      tags={tags}
      open={warnings.summaryOpen}
      onOpenChange={warnings.setSummaryOpen}
    >
      {children}
    </ContentWarning>
  ) : (
    children
  )
  return warnings.label ? (
    <ContentWarning
      className="mt-3"
      summary={warnings.label.label}
      labeledBy={warnings.label.labeledBy}
      open={warnings.labelOpen}
      onOpenChange={warnings.setLabelOpen}
    >
      {content}
    </ContentWarning>
  ) : (
    content
  )
}

/**
 * Where the route map goes while the post's content is behind a warning: a
 * route can show where someone lives or where they were hurt.
 */
export const HiddenRouteMap: FC<{ aspectClassName: string }> = ({
  aspectClassName
}) => (
  <div
    data-testid="hidden-route-map"
    className={cn(
      'flex flex-col items-center justify-center gap-2 rounded-lg border bg-muted/30 p-6 text-center text-sm text-muted-foreground',
      aspectClassName
    )}
  >
    <MapPinOff className="size-5" aria-hidden="true" />
    <p>The route map is hidden with the post&apos;s content.</p>
    <p className="font-medium text-foreground">Show content above to see it.</p>
  </div>
)
