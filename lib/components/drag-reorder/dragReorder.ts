import { type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'

// How far a pressed pointer may wander before the press becomes a drag, so a
// handle that is also a button still takes a tap as a click.
export const DRAG_SLOP_PX = 5
// A pointer this close to the top or bottom of what scrolls the list scrolls
// it, at this speed.
const SCROLL_EDGE_PX = 48
const SCROLL_PX_PER_SECOND = 600

const ROW_ATTRIBUTE = 'data-drag-id'
// What the rows' look keys on mid-drag (app/globals.css).
const STATE_ATTRIBUTE = 'data-drag'

interface Drag {
  // The list's rows as they stood when the drag began: the DOM keeps this
  // order until the drop, and the rows are only offset to show the new one.
  rows: HTMLElement[]
  tops: number[]
  heights: number[]
  from: number
  to: number
  // What a row moves by when the dragged one passes it.
  slot: number
  scroller: HTMLElement | null
  startScroll: number
}

// One press at a time, across every list on the page: the row it is on, and
// what lets go of it.
let pressed: { row: HTMLElement; abort: () => void } | null = null

// What scrolls the list: the nearest ancestor that does, else the page, or
// nothing when the list sits in a box pinned to the window that fits it whole.
const findScroller = (list: HTMLElement): HTMLElement | null => {
  for (let el: HTMLElement | null = list; el; el = el.parentElement) {
    const { overflowY, position } = getComputedStyle(el)
    const scrolls = overflowY === 'auto' || overflowY === 'scroll'
    if (scrolls && el.scrollHeight > el.clientHeight) return el
    if (position === 'fixed') return null
  }
  return document.scrollingElement as HTMLElement | null
}

const measure = (row: HTMLElement, list: HTMLElement): Drag => {
  const rows = Array.from(list.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.hasAttribute(ROW_ATTRIBUTE)
  )
  const boxes = rows.map((el) => el.getBoundingClientRect())
  const tops = boxes.map((box) => box.top)
  const heights = boxes.map((box) => box.height)
  const from = rows.indexOf(row)
  const gap = rows.length > 1 ? tops[1] - tops[0] - heights[0] : 0
  const scroller = findScroller(list)
  return {
    rows,
    tops,
    heights,
    from,
    to: from,
    slot: heights[from] + gap,
    scroller,
    startScroll: scroller?.scrollTop ?? 0
  }
}

// The browser follows a release with a click on what was pressed. After a
// drag that is not a request for whatever the handle does when clicked.
const swallowClickOn = (handle: HTMLElement) => {
  const swallow = (event: MouseEvent) => {
    clearTimeout(timer)
    if (!handle.contains(event.target as Node)) return
    event.preventDefault()
    event.stopPropagation()
  }
  window.addEventListener('click', swallow, { capture: true, once: true })
  // No click follows a finger that moved, so the listener must not outlive
  // this turn and eat the next real one.
  const timer = setTimeout(
    () => window.removeEventListener('click', swallow, { capture: true }),
    0
  )
}

/**
 * Reorders the rows of a vertical list by dragging, with a mouse, a finger or
 * a pen alike. Call it from the `onPointerDown` of whatever a row is picked up
 * by, inside the row or the row itself.
 *
 * Every row is a direct child of the list and carries `data-drag-id`. What a
 * finger picks it up by carries `data-drag-handle`, which turns off the
 * browser's own touch gestures there: without that it takes the drag for a
 * scroll and cancels the pointer.
 *
 * Nothing re-renders mid-drag. The rows keep their order in the document and
 * are offset to show the new one, and `data-drag` on them (`lifted` on the
 * dragged row and its handle, `sliding` on the rest) is what their look keys
 * on, in app/globals.css. `onReorder` is called once, on the drop, with the
 * dragged row's id and the id of the row whose place it took. Nothing is
 * reported for a row dropped where it started, put back with Escape, or whose
 * list went away.
 */
export const startDragReorder = <T extends string>(
  event: ReactPointerEvent<HTMLElement>,
  onReorder: (dragId: T, overId: T) => void
) => {
  // Only the main button starts a drag.
  if (event.button !== 0) return
  if (pressed) {
    if (pressed.row.isConnected) return
    // Its list went away before the release: a drawer closed, a page changed.
    pressed.abort()
  }
  const handle = event.currentTarget
  const row = handle.closest<HTMLElement>(`[${ROW_ATTRIBUTE}]`)
  const list = row?.parentElement
  if (!row || !list) return

  const { pointerId, clientY: startY } = event
  let lastY = startY
  // Null until the pointer has moved far enough for the press to be a drag,
  // and again once the drag is over.
  let drag: Drag | null = null
  let escaped = false
  let frame = 0
  let lastFrame = 0

  const place = () => {
    if (!drag) return
    const { rows, tops, heights, from, slot, scroller, startScroll } = drag
    const last = rows.length - 1
    const scrolled = (scroller?.scrollTop ?? 0) - startScroll
    // The row follows the pointer, but stays inside its list.
    const offset = Math.min(
      Math.max(lastY - startY + scrolled, tops[0] - tops[from]),
      tops[last] + heights[last] - tops[from] - heights[from]
    )
    const top = tops[from] + offset
    const bottom = top + heights[from]
    // It takes the place of the furthest row whose middle it has crossed.
    let to = from
    for (let i = from + 1; i <= last; i++) {
      if (bottom <= tops[i] + heights[i] / 2) break
      to = i
    }
    for (let i = from - 1; i >= 0; i--) {
      if (top >= tops[i] + heights[i] / 2) break
      to = i
    }
    drag.to = to
    rows.forEach((el, i) => {
      const shift =
        i === from
          ? offset
          : i > from && i <= to
            ? -slot
            : i < from && i >= to
              ? slot
              : 0
      el.style.transform = shift ? `translateY(${shift}px)` : ''
    })
  }

  const tick = (now: number) => {
    if (!drag) return
    if (!row.isConnected) return abort()
    const { scroller } = drag
    if (scroller) {
      // The page's own scroller spans the whole document, so the edges that
      // count there are the window's.
      const isPage = scroller === document.scrollingElement
      const box = scroller.getBoundingClientRect()
      const top = isPage ? 0 : box.top
      const bottom = isPage ? window.innerHeight : box.bottom
      const direction =
        lastY < top + SCROLL_EDGE_PX
          ? -1
          : lastY > bottom - SCROLL_EDGE_PX
            ? 1
            : 0
      // The first frame only starts the clock, and one that comes late, as
      // after a stalled tab, counts as 50ms: neither may lurch the list.
      const elapsed = lastFrame ? Math.min(now - lastFrame, 50) : 0
      scroller.scrollTop += (direction * SCROLL_PX_PER_SECOND * elapsed) / 1000
    }
    lastFrame = now
    // Every frame, so a scroll made by this, the wheel or the keyboard keeps
    // the row under the pointer.
    place()
    frame = requestAnimationFrame(tick)
  }

  // Ends the drag: the rows go back into the flow, in the new order when the
  // row was dropped somewhere else.
  const settle = (drop: boolean) => {
    if (!drag) return
    const { rows, from, to } = drag
    drag = null
    if (drop && to !== from && row.isConnected) {
      // The new order has to be on screen before the offsets go, or the rows
      // flash back to where they started for a frame.
      flushSync(() =>
        onReorder(
          rows[from].getAttribute(ROW_ATTRIBUTE) as T,
          rows[to].getAttribute(ROW_ATTRIBUTE) as T
        )
      )
    }
    for (const el of rows) {
      el.style.transform = ''
      el.removeAttribute(STATE_ATTRIBUTE)
    }
    handle.removeAttribute(STATE_ATTRIBUTE)
  }

  const onMove = (moved: PointerEvent) => {
    if (moved.pointerId !== pointerId || escaped) return
    // A mouse button let go over another window never reports its release.
    if (moved.pointerType === 'mouse' && moved.buttons === 0) return abort()
    lastY = moved.clientY
    if (!drag) {
      if (Math.abs(lastY - startY) < DRAG_SLOP_PX) return
      drag = measure(row, list)
      try {
        // Keeps the release, and the cursor, with the handle wherever the
        // pointer goes.
        handle.setPointerCapture(pointerId)
      } catch {
        // The pointer is already gone: the window listeners still end it.
      }
      for (const el of drag.rows) el.setAttribute(STATE_ATTRIBUTE, 'sliding')
      row.setAttribute(STATE_ATTRIBUTE, 'lifted')
      handle.setAttribute(STATE_ATTRIBUTE, 'lifted')
      window.addEventListener('keydown', onKeyDown, true)
      frame = requestAnimationFrame(tick)
    }
    place()
  }

  const onUp = (released: PointerEvent) => {
    if (released.pointerId !== pointerId) return
    const dragged = drag !== null || escaped
    // Wherever the pointer is let go, the row lands where it shows: it never
    // leaves its list, so there is no dropping it outside.
    lastY = released.clientY
    place()
    settle(true)
    stop()
    if (dragged) swallowClickOn(handle)
  }

  const onCancel = (cancelled: PointerEvent) => {
    if (cancelled.pointerId === pointerId) abort()
  }

  const onKeyDown = (key: KeyboardEvent) => {
    if (key.key !== 'Escape' || !drag) return
    // Escape puts the row back. It must not also close the drawer or the
    // dialog the list sits in.
    key.preventDefault()
    key.stopPropagation()
    escaped = true
    settle(false)
  }

  const stop = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    cancelAnimationFrame(frame)
    pressed = null
  }

  const abort = () => {
    settle(false)
    stop()
  }

  pressed = { row, abort }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
}
