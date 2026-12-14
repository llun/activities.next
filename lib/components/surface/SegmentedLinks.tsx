import type { LucideIcon } from 'lucide-react'
import Link from 'next/link'
import { ReactNode } from 'react'

import { cn } from '@/lib/utils'

import { SegmentedTrack } from './SegmentedTrack'

// The segmented track's look, shared by SegmentedControl (a client module:
// in-page radios) and SegmentedLinks below (plain links, so a Server
// Component can render it without adding client JavaScript to its route).

export interface SegmentedControlItem {
  value: string
  label: ReactNode
  icon?: LucideIcon
  /** `asLinks` only: where the item goes. */
  href?: string
  disabled?: boolean
}

// Segments that do not fit (a phone) scroll sideways inside the track, its
// scrollbar hidden. SegmentedTrack sets `data-fade-start` / `data-fade-end` on
// the side that has more, and the mask fades the last 24px there, so a cut
// segment reads as "scroll for more".
export const TRACK_CLASS =
  'bg-muted flex max-w-full p-1 gap-1 items-center sm:w-fit overflow-x-auto scroll-px-6 rounded-lg shadow-[inset_0_0_0_1px_var(--border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden data-fade-start:[--fade-start:1.5rem] data-fade-end:[--fade-end:1.5rem] [&:is([data-fade-start],[data-fade-end])]:[mask-image:linear-gradient(to_right,transparent,#000_var(--fade-start,0px),#000_calc(100%_-_var(--fade-end,0px)),transparent)]'

// Segments take less side padding below `sm` (10px, 8px at `sm` size) so more
// of them fit a phone before the track scrolls.
// The 4px track padding (`p-1`) creates equal 4px empty space around the
// segment items on top, bottom, left, and right. The rounded-md segments (2px,
// --radius-ctl) sit inside the track's square rounded-lg border (--radius, 0). The `after`
// pseudo-element (`after:-inset-y-1 after:-inset-x-0.5 first:after:-left-1
// last:after:-right-1`) expands the interactive hit area across the 4px track
// padding and 4px gaps, guaranteeing the full 44px (`md`) / 36px (`sm`) touch
// target and eliminating dead clicks in the padding and between segments.
export const SEGMENT_CLASS =
  'relative flex flex-[1_1_auto] cursor-pointer items-center justify-center gap-1.5 sm:gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText] aria-disabled:cursor-default aria-disabled:opacity-50 disabled:cursor-default disabled:opacity-50 sm:flex-none after:absolute after:-inset-y-1 after:-inset-x-0.5 first:after:-left-1 last:after:-right-1'

export const SIZE_CLASS = {
  md: 'min-h-9 py-1.5 px-2.5 sm:px-4',
  sm: 'min-h-7 py-1 px-2 sm:px-4 text-xs'
} as const

export const stateClass = (active: boolean) =>
  active
    ? 'bg-primary-fill text-primary-foreground shadow-[inset_0_-2px_0_var(--primary-edge)]'
    : // A tint of the text colour: darker than the --muted track in light,
      // lighter in dark (--control-active is white, invisible on the light track).
      'text-foreground hover:bg-foreground/8'

interface SegmentedLinksProps {
  items: ReadonlyArray<SegmentedControlItem>
  /** The current page's item `value`. */
  value: string
  /** Called with the chosen `value` on a plain click (client callers only). */
  onValueChange?: (value: string) => void
  /** `false` for links to a per-user dynamic route (a profile). */
  prefetch?: boolean
  size?: 'sm' | 'md'
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

/**
 * SegmentedControl's `asLinks` form: a `nav` of links, the current one
 * `aria-current="page"`. Not a client module, so a Server Component that
 * renders it ships no JavaScript for it beyond `next/link` and the small
 * `SegmentedTrack` that draws the edge fade.
 */
export const SegmentedLinks = ({
  items,
  value,
  onValueChange,
  prefetch,
  size = 'md',
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy
}: SegmentedLinksProps) => (
  <SegmentedTrack
    as="nav"
    current={value}
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
    className={cn(TRACK_CLASS, className)}
  >
    {items.map((item) => {
      const active = item.value === value
      const Icon = item.icon
      const content = (
        <>
          {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
          {item.label}
        </>
      )
      const classes = cn(SEGMENT_CLASS, SIZE_CLASS[size], stateClass(active))
      return item.disabled || !item.href ? (
        <span key={item.value} aria-disabled="true" className={classes}>
          {content}
        </span>
      ) : (
        <Link
          key={item.value}
          href={item.href}
          prefetch={prefetch}
          aria-current={active ? 'page' : undefined}
          className={classes}
          {...(onValueChange
            ? {
                onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
                  if (
                    event.button === 0 &&
                    !event.defaultPrevented &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    onValueChange(item.value)
                  }
                }
              }
            : {})}
        >
          {content}
        </Link>
      )
    })}
  </SegmentedTrack>
)
