import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import type { StatusPatch } from '@/lib/client/listPlaceChanges'

import {
  type ListPlace,
  type ListPlaceContent,
  type ListPlaceScroll,
  dropListPlace,
  getListPlaceGeneration,
  listenToListChanges,
  patchListContent,
  readListPlace,
  saveListPlace
} from './listPlaces'

// Rows remembered from the screen: when the first is gone after Back (deleted
// on its own page), the next one still there puts the page where it was.
const MAX_ANCHORS = 5
// Rows off screen are drawn at an estimated height (`feed-row`), so the page
// can move once more while the restored ones take their real one.
const SETTLE_FRAMES = 2

// The browser's id for the current history entry: it stays with the entry
// through reloads and address changes, and a link always gets a new one.
// Without the Navigation API there is none, and lists open afresh.
const getEntryKey = (): string | null =>
  typeof window === 'undefined'
    ? null
    : (window.navigation?.currentEntry?.key ?? null)

const getRows = () => [
  ...document.querySelectorAll<HTMLElement>('[data-status-id]')
]

const readScroll = (): ListPlaceScroll => {
  const seen = new Map<string, number>()
  const anchors: ListPlaceScroll['anchors'] = []
  for (const row of getRows()) {
    const statusId = row.dataset.statusId ?? ''
    // A pinned post can also be in the feed below: tell the two rows apart.
    const index = seen.get(statusId) ?? 0
    seen.set(statusId, index + 1)
    const { top, bottom } = row.getBoundingClientRect()
    if (bottom <= 0) continue
    if (top >= window.innerHeight) break
    anchors.push({ statusId, index, top })
    if (anchors.length === MAX_ANCHORS) break
  }
  return { scrollY: window.scrollY, anchors }
}

const scrollToAnchor = ({ anchors }: ListPlaceScroll): boolean => {
  const rows = getRows()
  for (const { statusId, index, top } of anchors) {
    const row = rows.filter((item) => item.dataset.statusId === statusId)[index]
    if (!row) continue
    const distance = row.getBoundingClientRect().top - top
    if (Math.abs(distance) > 1) {
      window.scrollBy({ top: distance, behavior: 'instant' })
    }
    return true
  }
  return false
}

/** Puts the page back; returns what stops the corrections that follow. */
export const restoreScroll = (scroll: ListPlaceScroll): (() => void) => {
  if (!scrollToAnchor(scroll)) {
    window.scrollTo({ top: scroll.scrollY, behavior: 'instant' })
  }
  let framesLeft = SETTLE_FRAMES
  let frame = 0
  const settle = () => {
    scrollToAnchor(scroll)
    framesLeft -= 1
    if (framesLeft > 0) frame = requestAnimationFrame(settle)
  }
  frame = requestAnimationFrame(settle)
  return () => cancelAnimationFrame(frame)
}

/**
 * The place of the entry on screen, used up by reading it. For a list that
 * stays on the page while Back changes what it is narrowed to.
 */
export const takeListPlace = <T>(
  listKey: string,
  viewerId: string | null
): ListPlace<T> | null => {
  const entryKey = getEntryKey()
  if (!entryKey) return null
  const place = readListPlace<T>(entryKey, listKey, viewerId)
  dropListPlace(entryKey, listKey)
  return place
}

/**
 * What this list held when the reader left this history entry, or null on a
 * fresh visit. Start the list's state from it; the position is put back as the
 * list first renders. A place serves one return: coming back again needs
 * another `useKeepListPlace` save.
 */
export const useRestoredListPlace = <T>(
  listKey: string,
  viewerId: string | null
): ListPlace<T> | null => {
  // While a link's page renders, the browser is still on the entry the link
  // was on. That entry never holds this list's place: it was used up when the
  // list came back there.
  const [restored] = useState(() => {
    const entryKey = getEntryKey()
    const place = entryKey
      ? readListPlace<T>(entryKey, listKey, viewerId)
      : null
    return entryKey && place ? { entryKey, listKey, place } : null
  })
  useLayoutEffect(() => {
    if (!restored) return
    dropListPlace(restored.entryKey, restored.listKey)
    return restoreScroll(restored.place.scroll)
  }, [restored])
  return restored?.place ?? null
}

interface UseKeepListPlaceParams<T> {
  /** Names the list and what it is narrowed to, such as `tag:running`. */
  listKey: string
  /** The signed-in profile's id, or null. */
  viewerId: string | null
  /** The list as it is now; null while it has nothing worth keeping. */
  getContent: () => ListPlaceContent<T> | null
  /**
   * `getListPlaceGeneration()` from when the page opened, for a list that is
   * first shown later (a tab) with posts the page came with.
   */
  generation?: number
}

/**
 * Saves the list and the position when the reader leaves its history entry, by
 * a link or by Back and Forward, for `useRestoredListPlace` to find. Returns a
 * function for a list that changes before it pushes its new address: it saves
 * at once, and that push then saves nothing.
 */
export const useKeepListPlace = <T>(params: UseKeepListPlaceParams<T>) => {
  const paramsRef = useRef(params)
  // The generation the list on screen was read in.
  const [firstGeneration] = useState(
    () => params.generation ?? getListPlaceGeneration()
  )
  const readInRef = useRef({
    listKey: params.listKey,
    generation: firstGeneration
  })
  useLayoutEffect(() => {
    paramsRef.current = params
    // Narrowed to something else in place: that is a new read.
    if (readInRef.current.listKey !== params.listKey) {
      readInRef.current = {
        listKey: params.listKey,
        generation: getListPlaceGeneration()
      }
    }
  })
  // Some buttons keep what they changed (a repost, a vote) to themselves, so
  // the list's own posts lack it: it is applied when they are saved.
  const changesRef = useRef<Array<[statusId: string, patch: StatusPatch]>>([])
  useLayoutEffect(
    () =>
      listenToListChanges((statusId, patch) => {
        changesRef.current.push([statusId, patch])
      }),
    []
  )
  // The entry this list is showing. Not always the current one: after a Back
  // the browser moves on first and this list leaves a moment later.
  const entryKeyRef = useRef<string | null>(null)
  const isKeptForPushRef = useRef(false)

  const keepPlace = useCallback(() => {
    const { listKey, viewerId, getContent } = paramsRef.current
    const entryKey = entryKeyRef.current
    // Forgotten since: these rows may show what the viewer just hid.
    if (readInRef.current.generation !== getListPlaceGeneration()) return
    const content =
      entryKey &&
      changesRef.current.reduce<ListPlaceContent<T> | null>(
        (current, [statusId, patch]) =>
          current && patchListContent(current, statusId, patch),
        getContent()
      )
    if (!entryKey || !content) return
    saveListPlace(entryKey, listKey, {
      ...content,
      viewerId,
      scroll: readScroll()
    })
  }, [])

  useLayoutEffect(() => {
    const navigation = window.navigation
    if (!navigation) return
    entryKeyRef.current = navigation.currentEntry?.key ?? null
    const { pathname } = window.location

    // Before a Back or Forward the list is still on screen as it was.
    const handleNavigate = (event: NavigateEvent) => {
      if (
        event.navigationType === 'traverse' &&
        navigation.currentEntry?.key === entryKeyRef.current
      ) {
        keepPlace()
      }
    }
    // A link's entry is added as its page is put in place, just before this
    // list is taken off screen.
    const handleEntryChange = (event: NavigationCurrentEntryChangeEvent) => {
      if (
        event.navigationType === 'push' &&
        event.from.key === entryKeyRef.current &&
        !isKeptForPushRef.current
      ) {
        keepPlace()
      }
      isKeptForPushRef.current = false
      // A new entry for the same page (a folder, a query) keeps this list.
      const entryKey = navigation.currentEntry?.key
      if (
        entryKey &&
        entryKey !== entryKeyRef.current &&
        window.location.pathname === pathname
      ) {
        entryKeyRef.current = entryKey
      }
    }
    navigation.addEventListener('navigate', handleNavigate)
    navigation.addEventListener('currententrychange', handleEntryChange)
    return () => {
      navigation.removeEventListener('navigate', handleNavigate)
      navigation.removeEventListener('currententrychange', handleEntryChange)
    }
  }, [keepPlace])

  return useCallback(() => {
    keepPlace()
    isKeptForPushRef.current = true
  }, [keepPlace])
}
