'use client'

import { KeyboardEvent } from 'react'

import { cn } from '@/lib/utils'

import {
  SEGMENT_CLASS,
  SIZE_CLASS,
  type SegmentedControlItem,
  SegmentedLinks,
  TRACK_CLASS,
  stateClass
} from './SegmentedLinks'
import { SegmentedTrack } from './SegmentedTrack'

export type { SegmentedControlItem }

interface BaseProps {
  items: ReadonlyArray<SegmentedControlItem>
  /** The chosen item's `value` (the current page, with `asLinks`). */
  value: string
  /** Called with the new `value`; required unless `asLinks`. */
  onValueChange?: (value: string) => void
  /**
   * Tab navigation: the items are links (each needs an `href`) and the current
   * one is `aria-current="page"`, instead of in-page state with radio
   * semantics.
   */
  asLinks?: boolean
  /**
   * `asLinks` only: `false` for links to a per-user dynamic route (a
   * profile), which are not prefetched (see Link prefetching in feeds).
   */
  prefetch?: boolean
  /** `md` is a 44px touch target (the default); `sm` is 36px. */
  size?: 'sm' | 'md'
  className?: string
}

/**
 * The group needs a name: `aria-label` text, or `aria-labelledby` pointing at
 * a visible label (a `FormRow` hands its label's id to a render-prop child).
 */
type Props = BaseProps &
  (
    | {
        /** Names the group: "Shade the calendar by", "Reports". */
        'aria-label': string
        'aria-labelledby'?: never
      }
    | {
        /** The id of the element that names the group. */
        'aria-labelledby': string
        'aria-label'?: never
      }
  )

/**
 * One control for a range, a filter or a set of tabs: the Fitness calendar's
 * "Activities | Distance | Duration" track, with the active segment in the
 * brand colour. In-page state is a `radiogroup` (one tab stop, the arrow keys
 * move and choose, Home and End jump); `asLinks` makes it a `nav` of links for
 * navigation between pages. Too many segments for a phone scroll sideways
 * inside the track instead of overflowing the page, with an edge fade on the
 * side that has more and the chosen segment kept in view.
 */
export const SegmentedControl = ({
  items,
  value,
  onValueChange,
  asLinks = false,
  prefetch,
  size = 'md',
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy
}: Props) => {
  if (asLinks) {
    return (
      <SegmentedLinks
        items={items}
        value={value}
        onValueChange={onValueChange}
        prefetch={prefetch}
        size={size}
        className={className}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
      />
    )
  }

  const enabled = items.filter((item) => !item.disabled)
  const checkedIndex = items.findIndex((item) => item.value === value)
  // The one tab stop: the checked segment, or the first enabled one when the
  // value matches nothing or matches a disabled segment, so the group is never
  // skipped by Tab.
  const tabStop =
    (checkedIndex >= 0 && !items[checkedIndex].disabled
      ? items[checkedIndex]
      : undefined) ?? enabled[0]

  // The enabled segment `direction` steps away from `from` (the focused
  // segment), wrapping around the group.
  const step = (from: number, direction: 1 | -1) => {
    for (let offset = 1; offset <= items.length; offset += 1) {
      const candidate =
        items[
          (from + direction * offset + items.length * offset) % items.length
        ]
      if (!candidate.disabled) return candidate
    }
    return undefined
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (enabled.length === 0) return
    // Arrows step from the focused segment (the tab stop when focus is on the
    // group itself), not from the checked value, which may be unknown or
    // disabled.
    const focused = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-value]'
    )?.dataset.value
    const from = items.findIndex((item) => item.value === focused)
    const origin =
      from >= 0 ? from : items.indexOf(tabStop as (typeof items)[0])
    let next: SegmentedControlItem | undefined
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = step(origin, 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = step(origin, -1)
    } else if (event.key === 'Home') {
      next = enabled[0]
    } else if (event.key === 'End') {
      next = enabled[enabled.length - 1]
    }
    if (!next) return
    event.preventDefault()
    onValueChange?.(next.value)
    // The roving tab stop moves with the choice; focus follows it.
    event.currentTarget
      .querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)
      ?.focus()
  }

  return (
    <SegmentedTrack
      current={value}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onKeyDown={onKeyDown}
      className={cn(TRACK_CLASS, className)}
    >
      {items.map((item) => {
        const active = item.value === value
        const Icon = item.icon
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={item.value}
            disabled={item.disabled}
            tabIndex={item === tabStop ? 0 : -1}
            onClick={() => onValueChange?.(item.value)}
            className={cn(SEGMENT_CLASS, SIZE_CLASS[size], stateClass(active))}
          >
            {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
            {item.label}
          </button>
        )
      })}
    </SegmentedTrack>
  )
}
