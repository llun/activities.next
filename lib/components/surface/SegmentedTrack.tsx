'use client'

import { type ComponentPropsWithoutRef, useEffect, useRef } from 'react'

// How far in from an edge the chosen segment is scrolled, so it clears the
// 24px (`1.5rem`) edge fade in TRACK_CLASS.
const FADE_PX = 24

type Props = ComponentPropsWithoutRef<'div'> & {
  /** `nav` for a set of links, `div` for a radio group. */
  as?: 'div' | 'nav'
  /** The chosen segment's value: a change scrolls it into view. */
  current: string
}

/**
 * The segmented control's scrolling track. When the segments overflow (a
 * phone), it marks the side or sides that have more with `data-fade-start` /
 * `data-fade-end`, which TRACK_CLASS turns into an edge fade, and keeps the
 * chosen segment (`aria-checked` or `aria-current`) in view. It scrolls the
 * track itself, never the page, and jumps rather than animates.
 */
export const SegmentedTrack = ({
  as: Tag = 'div',
  current,
  children,
  ...rest
}: Props) => {
  const track = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = track.current
    if (!element) return
    const update = () => {
      // Negative in a right-to-left track.
      const scrolled = Math.abs(element.scrollLeft)
      const overflow = element.scrollWidth - element.clientWidth
      element.toggleAttribute('data-fade-start', scrolled > 1)
      element.toggleAttribute('data-fade-end', overflow - scrolled > 1)
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    const element = track.current
    const chosen = element?.querySelector(
      '[aria-checked="true"],[aria-current="page"]'
    )
    if (!element || !chosen) return
    const box = element.getBoundingClientRect()
    const item = chosen.getBoundingClientRect()
    if (item.left < box.left + FADE_PX) {
      element.scrollLeft -= box.left + FADE_PX - item.left
    } else if (item.right > box.right - FADE_PX) {
      element.scrollLeft += item.right - box.right + FADE_PX
    }
  }, [current])

  return (
    <Tag ref={track} {...rest}>
      {children}
    </Tag>
  )
}
