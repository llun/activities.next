'use client'

import { type ComponentPropsWithoutRef, useEffect, useRef } from 'react'

// How far in from an edge the chosen segment is scrolled, so it clears the
// 24px (`1.5rem`) edge fade in TRACK_CLASS.
const FADE_PX = 24

// Scrolls the track so `item` clears the edge fades.
const scrollClear = (element: HTMLElement, item: Element) => {
  const box = element.getBoundingClientRect()
  const rect = item.getBoundingClientRect()
  if (rect.left < box.left + FADE_PX) {
    element.scrollLeft -= box.left + FADE_PX - rect.left
  } else if (rect.right > box.right - FADE_PX) {
    element.scrollLeft += rect.right - box.right + FADE_PX
  }
}

const isFocusVisible = (element: Element) => {
  try {
    return element.matches(':focus-visible')
  } catch {
    // An engine without the selector: treat focus as keyboard focus.
    return true
  }
}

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
 * chosen segment (`aria-checked` or `aria-current`) and the focused one
 * clear of the fades. It scrolls the track itself, never the page, and jumps
 * rather than animates.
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
    // A keyboard user tabbing through links moves focus, not the choice.
    // Keyboard focus only: a press focuses on pointer-down, and scrolling
    // then would move the segment from under the pointer and lose the click
    // (a pressed segment scrolls clear once chosen, below).
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (
        target instanceof Element &&
        target !== element &&
        isFocusVisible(target)
      ) {
        scrollClear(element, target)
      }
    }
    element.addEventListener('focusin', onFocusIn)
    // The track keeps its size on a phone when its segments change (a live
    // count, a new item), so the segments are watched too.
    const resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const watch = () => {
      resize?.disconnect()
      resize?.observe(element)
      for (const child of Array.from(element.children)) resize?.observe(child)
      update()
    }
    watch()
    const mutation =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(watch)
    mutation?.observe(element, { childList: true })
    return () => {
      element.removeEventListener('scroll', update)
      element.removeEventListener('focusin', onFocusIn)
      resize?.disconnect()
      mutation?.disconnect()
    }
  }, [])

  useEffect(() => {
    const element = track.current
    const chosen = element?.querySelector(
      '[aria-checked="true"],[aria-current="page"]'
    )
    if (!element || !chosen) return
    scrollClear(element, chosen)
  }, [current])

  return (
    <Tag ref={track} {...rest}>
      {children}
    </Tag>
  )
}
