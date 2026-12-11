'use client'

import { EyeOff, MapPinOff } from 'lucide-react'
import { FC, ReactNode, useState } from 'react'

import { ContentWarning } from '@/lib/components/posts/content-warning'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import { Button } from '@/lib/components/ui/button'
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
  /**
   * Why the route map waits behind a cover of its own once the warnings are
   * open: the post's photos are covered (a sensitive post, a media label, or
   * the reader's Media display), and in the feed the route image is one of
   * them. Null once the reader shows it.
   */
  mapCover: { label: string; detail: string } | null
  showMap: () => void
  /**
   * The post's photos are covered for this reader, shown map or not: the
   * enlarged map then opens on its own, without the photos beside it.
   */
  photosCovered: boolean
}

type OpenState = {
  statusId: string
  label: boolean
  summary: boolean
  map: boolean
}

export const useActivityContentWarnings = (
  status: StatusNote
): ActivityContentWarnings => {
  const { warning: label, mediaCover } = usePostModeration(status)
  const summary = status.summary?.trim() || null
  const closed: OpenState = {
    statusId: status.id,
    label: false,
    summary: false,
    map: false
  }
  const [open, setOpen] = useState<OpenState>(closed)
  // Another post on the same mounted page starts closed again.
  const current = open.statusId === status.id ? open : closed
  const labelOpen = Boolean(label) && current.label
  const summaryOpen = Boolean(summary) && current.summary
  const contentHidden =
    (Boolean(label) && !labelOpen) || (summary !== null && !summaryOpen)
  return {
    label,
    summary,
    labelOpen,
    summaryOpen,
    // Closing a warning hides all it held again, as the feed's card remounts
    // closed: the author's warning inside it, and a map shown past its cover.
    setLabelOpen: (next) =>
      setOpen(
        next
          ? { ...current, label: true }
          : { ...current, label: false, summary: false, map: false }
      ),
    setSummaryOpen: (next) =>
      setOpen(
        next
          ? { ...current, summary: true }
          : { ...current, summary: false, map: false }
      ),
    contentHidden,
    mapCover: mediaCover && !current.map ? mediaCover : null,
    showMap: () => setOpen({ ...current, map: true }),
    photosCovered: mediaCover !== null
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
      // Inside a label's card it sits as the feed nests it.
      className={warnings.label ? 'mt-2' : 'mt-3'}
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
 * Where the route map goes while the post's content is behind a warning (a
 * route can show where someone lives or where they were hurt), or while its
 * photos are covered, with its own Show map then.
 */
export const HiddenRouteMap: FC<{
  aspectClassName: string
  cover?: { label: string; detail: string } | null
  onShow?: () => void
}> = ({ aspectClassName, cover, onShow }) => (
  <div
    data-testid="hidden-route-map"
    className={cn(
      'flex flex-col items-center justify-center gap-2 rounded-lg border bg-muted/30 p-6 text-center text-sm text-muted-foreground',
      aspectClassName
    )}
  >
    {cover ? (
      <>
        <EyeOff className="size-5" aria-hidden="true" />
        <p className="font-medium text-foreground">{cover.label}</p>
        <p>{cover.detail}</p>
        <Button type="button" variant="outline" size="sm" onClick={onShow}>
          Show map
        </Button>
      </>
    ) : (
      <>
        <MapPinOff className="size-5" aria-hidden="true" />
        <p>The route map is hidden with the post&apos;s content.</p>
        <p className="font-medium text-foreground">
          Show content above to see it.
        </p>
      </>
    )}
  </div>
)
