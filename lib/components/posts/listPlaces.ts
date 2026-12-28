import {
  type StatusPatch,
  connectListPlaces
} from '@/lib/client/listPlaceChanges'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status } from '@/lib/types/domain/status'

import { removeOriginalStatus, updateMatchingStatus } from './statusArray'

// Where the reader was in a list of posts, kept while they are on another page
// so Back or Forward brings the same posts and position back
// (`useListPlace.ts` has the hooks lists use). In memory only, for a while, and
// for one viewer: a reload loses them, and a profile switch or a sign-out drops
// them, as not every switch loads a new document.

export interface ListPlaceFeed {
  statuses: Status[]
  /** What Load more continues from: a post's id, or a list's own row id. */
  cursor: string | null
}

export interface ListPlaceContent<T> {
  feeds: Record<string, ListPlaceFeed>
  /** The Media tab's grid, whose items are attachments rather than posts. */
  attachments?: Attachment[]
  /** Everything else the list needs to carry on; never holds posts. */
  state: T
}

export interface ListPlaceScroll {
  scrollY: number
  /** The rows on screen, first first: a later one stands in for a gone one. */
  anchors: Array<{ statusId: string; index: number; top: number }>
}

export interface ListPlace<T> extends ListPlaceContent<T> {
  viewerId: string | null
  scroll: ListPlaceScroll
}

interface StoredPlace extends ListPlace<unknown> {
  savedAt: number
}

/** A list left longer ago than this is read from the server again. */
export const MAX_PLACE_AGE_MS = 30 * 60 * 1000
const MAX_PLACES = 10
const MAX_STATUSES = 1000

const places = new Map<string, StoredPlace>()

/** Told of every change to a post, for a list still on screen. */
export type ListChangeListener = (statusId: string, patch: StatusPatch) => void
const listeners = new Set<ListChangeListener>()

let generation = 0

/**
 * Moves on each time the kept lists are forgotten. A list on screen then holds
 * posts from before that change, so it must not save them when it is left.
 */
export const getListPlaceGeneration = () => generation

/** Returns what stops it. */
export const listenToListChanges = (listener: ListChangeListener) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getPlaceKey = (entryKey: string, listKey: string) =>
  `${entryKey} ${listKey}`

const countStatuses = ({ feeds }: ListPlace<unknown>) =>
  Object.values(feeds).reduce((sum, { statuses }) => sum + statuses.length, 0)

/** Oldest first out; the newest place always stays, whatever its length. */
export const saveListPlace = (
  entryKey: string,
  listKey: string,
  place: ListPlace<unknown>
) => {
  const key = getPlaceKey(entryKey, listKey)
  places.delete(key)
  places.set(key, { ...place, savedAt: Date.now() })
  let total = [...places.values()].reduce(
    (sum, item) => sum + countStatuses(item),
    0
  )
  for (const [oldKey, old] of places) {
    if (oldKey === key) break
    if (places.size <= MAX_PLACES && total <= MAX_STATUSES) break
    places.delete(oldKey)
    total -= countStatuses(old)
  }
}

/** The place, unless it is old or another profile (or nobody) was looking. */
export const readListPlace = <T>(
  entryKey: string,
  listKey: string,
  viewerId: string | null
): ListPlace<T> | null => {
  const place = places.get(getPlaceKey(entryKey, listKey))
  return place?.viewerId === viewerId &&
    Date.now() - place.savedAt <= MAX_PLACE_AGE_MS
    ? (place as ListPlace<unknown> as ListPlace<T>)
    : null
}

export const dropListPlace = (entryKey: string, listKey: string) => {
  places.delete(getPlaceKey(entryKey, listKey))
}

/**
 * The cursor after `statuses` replaced the feed's own. The database ignores a
 * `max_id` that matches no row, which would restart paging from the newest
 * page, so a cursor on a removed post steps back to the last one left. Null
 * when none is left.
 */
export const getFeedCursorAfter = (
  { statuses: previous, cursor }: ListPlaceFeed,
  statuses: Status[]
): string | null => {
  const holdsCursor = ({ id }: Status) => id === cursor
  return previous.some(holdsCursor) && !statuses.some(holdsCursor)
    ? (statuses.at(-1)?.id ?? null)
    : cursor
}

/**
 * The list after a change to one of its posts. Null when nothing is left to
 * page on from: that list starts over.
 */
export const patchListContent = <C extends ListPlaceContent<unknown>>(
  content: C,
  statusId: string,
  patch: StatusPatch
): C | null => {
  const feeds: ListPlaceContent<unknown>['feeds'] = {}
  for (const [name, feed] of Object.entries(content.feeds)) {
    const statuses = patch
      ? updateMatchingStatus(feed.statuses, statusId, patch)
      : removeOriginalStatus(feed.statuses, statusId)
    const cursor = getFeedCursorAfter(feed, statuses)
    if (feed.cursor && !cursor) return null
    feeds[name] = { statuses, cursor }
  }
  return {
    ...content,
    feeds,
    attachments: patch
      ? content.attachments
      : content.attachments?.filter((item) => item.statusId !== statusId)
  }
}

connectListPlaces({
  update: (statusId, patch) => {
    for (const [key, place] of places) {
      const next = patchListContent(place, statusId, patch)
      if (next) places.set(key, next)
      else places.delete(key)
    }
    for (const listener of listeners) listener(statusId, patch)
  },
  forget: () => {
    generation += 1
    places.clear()
  }
})
