'use client'

import { useEffect, useSyncExternalStore } from 'react'

import { getGalleryLifers } from '@/lib/client'
import type { GalleryLifer } from '@/lib/services/gallery/galleryEntities'
import { GALLERY_LIFERS_MAX_MEDIA_IDS } from '@/lib/services/gallery/gallerySpecies'

// Lifer tags on posts. Each photo of a local post asks whether it is the first
// sighting of a species on its author's life list; the asks of one moment are
// sent together, an author at a time, so a timeline page makes one request per
// author rather than one per photo. Answers are kept for the page's life: a
// tag follows the list, which changes only when its owner edits a photo.

// `undefined`: not answered yet; `null`: not a Lifer.
type Answer = GalleryLifer | null

const answers = new Map<string, Answer>()
// Photos queued or on their way, so a photo shown twice (a pinned post that is
// also in the timeline) is asked about once.
const asking = new Set<string>()
const pending = new Map<string, Set<string>>()
// Authors whose life list this viewer may not see: nothing more is asked.
const closedAuthors = new Set<string>()
const listeners = new Set<() => void>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let generation = 0

const toKey = (actorId: string, mediaId: string) => `${actorId}\n${mediaId}`

const emit = () => {
  for (const listener of listeners) listener()
}

const settle = (
  actorId: string,
  mediaIds: readonly string[],
  lifers: readonly GalleryLifer[] | null
) => {
  const byMediaId = new Map((lifers ?? []).map((l) => [l.mediaId, l]))
  for (const mediaId of mediaIds) {
    const key = toKey(actorId, mediaId)
    asking.delete(key)
    // A failed ask (`null`) is not remembered, so the photo is asked about
    // again the next time it is shown.
    if (lifers) answers.set(key, byMediaId.get(mediaId) ?? null)
  }
}

// Each author's answers are shown as soon as they arrive, whatever the other
// authors' asks are doing.
const askAuthor = async (actorId: string, mediaIds: string[]) => {
  const started = generation
  for (let start = 0; start < mediaIds.length;) {
    const chunk = mediaIds.slice(start, start + GALLERY_LIFERS_MAX_MEDIA_IDS)
    start += chunk.length
    let lifers: unknown
    try {
      lifers = await getGalleryLifers(actorId, chunk)
    } catch {
      lifers = undefined
    }
    // Answers to asks made before a reset belong to nobody.
    if (started !== generation) return
    if (lifers === null) {
      closedAuthors.add(actorId)
      settle(actorId, mediaIds.slice(start - chunk.length), [])
      emit()
      return
    }
    if (!Array.isArray(lifers)) {
      // A failed ask, or an answer of the wrong shape, shows no tag; the post
      // itself is unaffected.
      settle(actorId, chunk, null)
      continue
    }
    settle(actorId, chunk, lifers as GalleryLifer[])
    emit()
  }
}

const flush = () => {
  flushTimer = null
  const batch = [...pending.entries()]
  pending.clear()
  for (const [actorId, mediaIds] of batch) {
    void askAuthor(actorId, [...mediaIds])
  }
}

const request = (actorId: string, mediaId: string) => {
  const key = toKey(actorId, mediaId)
  if (answers.has(key) || asking.has(key)) return
  if (closedAuthors.has(actorId)) {
    answers.set(key, null)
    return
  }
  asking.add(key)
  const asked = pending.get(actorId) ?? new Set<string>()
  asked.add(mediaId)
  pending.set(actorId, asked)
  flushTimer ??= setTimeout(flush, 0)
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * The Lifer tag of a photo of a post on this server, or null while it is
 * asked for and when the photo is not a Lifer (or its author's life list is not
 * for this viewer). Pass a null `mediaId` for a photo that cannot be one.
 */
export const useGalleryLifer = (
  actorId: string,
  mediaId: string | null | undefined
): GalleryLifer | null => {
  const key = mediaId ? toKey(actorId, mediaId) : null
  const answer = useSyncExternalStore(
    subscribe,
    () => (key ? answers.get(key) : undefined),
    () => undefined
  )
  useEffect(() => {
    if (mediaId) request(actorId, mediaId)
  }, [actorId, mediaId])
  return answer ?? null
}

/** Tests only: forget every answer. */
export const resetGalleryLifersForTests = () => {
  generation += 1
  answers.clear()
  asking.clear()
  pending.clear()
  closedAuthors.clear()
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
}
