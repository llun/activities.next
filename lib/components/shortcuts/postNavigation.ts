import { ENTER_OPENS, POST_ROW_SELECTOR } from './pageShortcut'

/**
 * What Enter clicks, the first one in the row: the link in a post's header
 * (`StatusDetailLink`), a notification's subject, else the person it is about.
 */
const OPEN_POST_SELECTOR = '[data-open-post]'
/** A repost in the carousel, a strip that scrolls sideways. */
const CAROUSEL_ROW_SELECTOR = `[role="region"] > ${POST_ROW_SELECTOR}`
const ROW_GAP = 8
// How far past the last post the page scrolls, so what loads more posts there
// (`useLoadMoreOnVisible`) comes into view.
const LIST_END_MARGIN = 96

/** The rows a move goes to; -1 or past the end when there is none. */
interface Place {
  previous: number
  next: number
}

/**
 * The post `j` or `k` last went to and the posts around it, by id, so the next
 * press carries on from there when that post was deleted, hidden or drawn anew
 * and the focus fell to the page.
 */
let lastPlace: { path: string; ids: string[]; index: number } | null = null

const getId = (row: HTMLElement) => row.dataset.postRow ?? ''

// Rows in a hidden part of the page are skipped (jsdom has no checkVisibility).
const getRows = () =>
  Array.from(document.querySelectorAll<HTMLElement>(POST_ROW_SELECTOR)).filter(
    (row) => row.checkVisibility?.() ?? true
  )

const getCarousel = (row: HTMLElement) =>
  row.matches(CAROUSEL_ROW_SELECTOR) ? row.parentElement : null

/**
 * The bottom edge of whatever is stuck to the top of the screen above `row`
 * (the page header, the phone bar, the connection strip), found by looking at
 * what is painted there: their heights differ per page and width.
 */
const getHeaderBottom = (row: HTMLElement): number => {
  // A repost can sit past the side of the screen; its carousel never does.
  const { left, width } = (getCarousel(row) ?? row).getBoundingClientRect()
  let bottom = 0
  // Bars stack, so look again under each one found.
  for (let bars = 0; bars < 4; bars++) {
    let below = bottom
    const painted =
      document.elementsFromPoint?.(left + width / 2, bottom + 1) ?? []
    for (const element of painted) {
      const { position } = getComputedStyle(element)
      if (position !== 'sticky' && position !== 'fixed') continue
      // The launch shell scrolls the page inside a fixed box.
      if (element.contains(row)) continue
      const rect = element.getBoundingClientRect()
      if (rect.height < window.innerHeight / 2) {
        below = Math.max(below, rect.bottom)
      }
    }
    if (below === bottom) break
    bottom = below
  }
  return bottom
}

const isOnScreen = (element: Element, headerBottom: number, margin = 0) => {
  const { top, bottom } = element.getBoundingClientRect()
  return bottom > headerBottom - margin && top < window.innerHeight + margin
}

const getFirstOnScreen = (rows: HTMLElement[], headerBottom: number) => {
  const first = rows.findIndex((row) => isOnScreen(row, headerBottom))
  if (first === -1) {
    // A tall composer fills the screen, or the list ends above it.
    const below = rows.findIndex(
      (row) => row.getBoundingClientRect().top >= window.innerHeight
    )
    return below === -1 ? rows.length - 1 : below
  }
  // A post already scrolled away but for its end gives way to the next one
  // (reposts side by side all scroll away together).
  const isEndOfPost = (row: HTMLElement) => {
    const { top, bottom } = row.getBoundingClientRect()
    return (
      top < headerBottom &&
      bottom - headerBottom < (window.innerHeight - headerBottom) / 2
    )
  }
  const better = rows.findIndex(
    (row) => isOnScreen(row, headerBottom) && !isEndOfPost(row)
  )
  return better === -1 ? first : better
}

const aroundRow = (index: number): Place => ({
  previous: index - 1,
  next: index + 1
})

const getRememberedPlace = (
  rows: HTMLElement[],
  headerBottom: number
): Place | null => {
  if (!lastPlace || lastPlace.path !== window.location.pathname) return null
  const { ids, index } = lastPlace
  // A post can be listed twice (pinned, then in its place): take the closest.
  const find = (id: string) =>
    rows.reduce(
      (found, row, at) =>
        getId(row) === id &&
        (found === -1 || Math.abs(at - index) < Math.abs(found - index))
          ? at
          : found,
      -1
    )
  const same = find(ids[index])
  if (same !== -1) {
    return isOnScreen(rows[same], headerBottom) ? aroundRow(same) : null
  }
  const isNear = (at: number) =>
    isOnScreen(rows[at], headerBottom, window.innerHeight)
  for (const id of ids.slice(index + 1)) {
    const next = find(id)
    if (next === -1) continue
    return isNear(next) ? { previous: next - 1, next } : null
  }
  for (const id of ids.slice(0, index).reverse()) {
    const previous = find(id)
    if (previous === -1) continue
    return isNear(previous) ? { previous, next: previous + 1 } : null
  }
  return null
}

/** Where the reader is, or null to start at the first post on screen. */
const getPlace = (rows: HTMLElement[], headerBottom: number): Place | null => {
  const active = document.activeElement
  if (!active || active === document.body) {
    return getRememberedPlace(rows, headerBottom)
  }
  const row = active.closest<HTMLElement>(POST_ROW_SELECTOR)
  // Scrolled away from: carry on from what is on screen instead.
  if (!isOnScreen(row ?? active, headerBottom)) return null
  if (row) return aroundRow(rows.indexOf(row))
  // Between posts: an Undo row, "Show earlier posts", Load more.
  if (!active.closest('main')) return null
  const next = rows.findIndex(
    (other) =>
      active.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING
  )
  if (next === 0) return null
  return next === -1
    ? { previous: rows.length - 1, next: rows.length }
    : { previous: next - 1, next }
}

let labelCount = 0
const getElementId = (element: Element) =>
  (element.id ||= `post-row-label-${++labelCount}`)

const findOwn = (row: HTMLElement, selector: string) =>
  Array.from(row.querySelectorAll<HTMLElement>(selector)).find(
    (element) => element.closest(POST_ROW_SELECTOR) === row
  )

/**
 * The text of the row's post, or its content warning when it has one. In a
 * combined thread only the first post counts, never a later part or a reply
 * tucked under it: each of those is a `data-open-row` of its own.
 */
const findText = (row: HTMLElement) => {
  const text = findOwn(row, '[data-content-warning], .markdown-content')
  if (!text || !row.matches('[data-combined-post]')) return text
  const firstPost = row.querySelector('[data-open-row]')
  return text.closest('[data-open-row]') === firstPost ? text : undefined
}

// A click in the blank part of a row that can take focus gives it the focus.
// The reader did not ask for that row, so Enter must not leave the page. Only
// clicks inside a row count: one in the list of shortcuts gives the focus back
// to the row, and Enter still opens it.
document.addEventListener(
  'pointerdown',
  ({ target }) => {
    if ((target as Element).closest?.(POST_ROW_SELECTOR)) clearEnterOpens()
  },
  true
)

const clearEnterOpens = () =>
  document
    .querySelectorAll(`[${ENTER_OPENS}]`)
    .forEach((row) => row.removeAttribute(ENTER_OPENS))

/**
 * Makes the row take focus and say which post it is. Done here, not in the
 * row's own markup, so the feed ships nothing for it. The `tabindex` stays
 * when the focus moves on, so the list of shortcuts can give it back.
 */
const prepareRow = (row: HTMLElement) => {
  if (!row.hasAttribute('tabindex')) row.tabIndex = -1
  if (row.tagName !== 'ARTICLE' && !row.hasAttribute('role')) {
    row.setAttribute('role', 'group')
  }
  const { postLabel } = row.dataset
  if (postLabel) row.setAttribute('aria-label', postLabel)
  if (!row.hasAttribute('aria-label')) {
    const name =
      findOwn(row, OPEN_POST_SELECTOR) ??
      findOwn(row, 'time') ??
      // The line in place of a post the reader's settings hide.
      findOwn(row, '[data-hidden-post]')
    if (name) row.setAttribute('aria-labelledby', getElementId(name))
  }
  const text = findText(row)
  if (text) row.setAttribute('aria-describedby', getElementId(text))
  else row.removeAttribute('aria-describedby')
}

const scrollToRow = (row: HTMLElement) => {
  const carousel = getCarousel(row)
  if (carousel) {
    const strip = carousel.getBoundingClientRect()
    const { left, right } = row.getBoundingClientRect()
    if (left < strip.left || right > strip.right) {
      carousel.scrollBy({ left: left - strip.left, behavior: 'instant' })
    }
  }
  // Twice: a header that only sticks once the page has moved is measured
  // where it ends up.
  for (let pass = 0; pass < 2; pass++) {
    const headerBottom = getHeaderBottom(row)
    const { top, bottom } = row.getBoundingClientRect()
    if (top >= headerBottom && bottom <= window.innerHeight) return
    window.scrollBy({
      top: top - headerBottom - ROW_GAP,
      behavior: 'instant'
    })
  }
}

/** Moves the focus to the next or previous post; stops at the ends. */
export const movePostFocus = (direction: 'next' | 'previous') => {
  const rows = getRows()
  if (rows.length === 0) return
  const headerBottom = getHeaderBottom(rows[0])
  const index =
    getPlace(rows, headerBottom)?.[direction] ??
    getFirstOnScreen(rows, headerBottom)
  if (index < 0) return
  if (index >= rows.length) {
    const end = rows[rows.length - 1].getBoundingClientRect().bottom
    const hidden = end + LIST_END_MARGIN - window.innerHeight
    if (hidden > 0) window.scrollBy({ top: hidden, behavior: 'instant' })
    return
  }
  const row = rows[index]
  prepareRow(row)
  clearEnterOpens()
  if (findOwn(row, OPEN_POST_SELECTOR)) row.setAttribute(ENTER_OPENS, '')
  scrollToRow(row)
  row.focus({ preventScroll: true })
  lastPlace = { path: window.location.pathname, ids: rows.map(getId), index }
}

/** Opens a post the way a click on its time does. */
export const openPostRow = (row: HTMLElement) =>
  findOwn(row, OPEN_POST_SELECTOR)?.click()
