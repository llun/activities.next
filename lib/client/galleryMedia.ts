import type {
  GalleryDayKey,
  GalleryLifeListResponse,
  GalleryLifer,
  GalleryMapResponse,
  GalleryMediaFacetsResponse,
  GalleryMediaIdsResponse,
  GalleryMediaPage,
  GallerySubjectsResponse
} from '@/lib/services/gallery/galleryEntities'
import type {
  GalleryMediaSort,
  GalleryShow,
  MediaSubjectCategory
} from '@/lib/types/database/gallery'
import { toIdPathSegment } from '@/lib/utils/urlToId'

import { parseApiError } from './http'

export interface GetGalleryMediaOptions {
  maxId?: string
  limit?: number
  /** Owner only: limit a page to one gallery day. */
  dayKey?: GalleryDayKey
  /** Cancel a page read when its host or query goes away. */
  signal?: AbortSignal
  /** A `toSubjectKey` key, sent verbatim. */
  subject?: string
  /** Words every photo must match (alt text, species, and owner-only place). */
  q?: string
  category?: MediaSubjectCategory
  /** Owner only; anyone else gets a 422. */
  gearId?: string
  /**
   * Owner only: `all` posted or added media, just the `hidden` ones, or the
   * ones `not_posted` yet. Without it the server answers with the gallery
   * (`in_gallery`); for anyone but the owner it is ignored.
   */
  show?: GalleryShow
  /** Date orders: the previous page's `nextCursor`. */
  cursor?: string
  sort?: GalleryMediaSort
  /** A place name in any spelling, or `none`. */
  place?: string
  /** YYYY-MM-DD, inclusive. */
  takenFrom?: string
  takenTo?: string
  /** A fitness file id, or `none`. */
  activityId?: string
  albumId?: string
  /** Owner only: ask for `total` (and `inAlbumTotal`) on the first page. */
  includeTotal?: boolean
  /** Owner only: ask for per-day stats (`days`) on each page. */
  includeDays?: boolean
}

const galleryUrl = (
  actorId: string,
  segment: string,
  query?: URLSearchParams
) => {
  const search = query?.toString()
  return `/api/v1/accounts/${toIdPathSegment(actorId)}/gallery/${segment}${
    search ? `?${search}` : ''
  }`
}

const readGallery = async <T>(
  url: string,
  fallbackMessage: string,
  signal?: AbortSignal
): Promise<T> => {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal ? { signal } : null)
  })
  if (!response.ok) {
    throw new Error(await parseApiError(response, fallbackMessage))
  }
  return (await response.json()) as T
}

// The life list and the map answer 404 when the owner has not made them
// public, which is an ordinary "nothing to show", not a failure.
const readGalleryOrNull = async <T>(
  url: string,
  fallbackMessage: string
): Promise<T | null> => {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(await parseApiError(response, fallbackMessage))
  }
  return (await response.json()) as T
}

/** A page of the account's gallery photos, newest upload first. */
export const getGalleryMedia = async (
  actorId: string,
  {
    maxId,
    limit,
    dayKey,
    signal,
    subject,
    q,
    category,
    gearId,
    show,
    cursor,
    sort,
    place,
    takenFrom,
    takenTo,
    activityId,
    albumId,
    includeTotal,
    includeDays
  }: GetGalleryMediaOptions = {}
): Promise<GalleryMediaPage> => {
  const query = new URLSearchParams()
  if (maxId !== undefined) query.set('max_id', maxId)
  if (limit !== undefined) query.set('limit', String(limit))
  if (dayKey !== undefined) query.set('day_key', dayKey)
  if (subject !== undefined) query.set('subject', subject)
  const trimmedQ = q?.trim()
  if (trimmedQ) query.set('q', trimmedQ)
  if (category !== undefined) query.set('category', category)
  if (gearId !== undefined) query.set('gear_id', gearId)
  if (show !== undefined) query.set('show', show)
  if (cursor !== undefined) query.set('cursor', cursor)
  if (sort !== undefined) query.set('sort', sort)
  if (place !== undefined) query.set('place', place)
  if (takenFrom !== undefined) query.set('taken_from', takenFrom)
  if (takenTo !== undefined) query.set('taken_to', takenTo)
  if (activityId !== undefined) query.set('activity_id', activityId)
  if (albumId !== undefined) query.set('album_id', albumId)
  if (includeTotal) query.set('include_total', 'true')
  if (includeDays) query.set('include_days', 'true')
  return readGallery<GalleryMediaPage>(
    galleryUrl(actorId, 'media', query),
    'Failed to load photos.',
    signal
  )
}

/**
 * Owner only: the ids of one day's matches, `limit` at most, in `sort` order,
 * minus `albumId` members.
 */
export const getGalleryMediaIds = async (
  actorId: string,
  {
    subject,
    q,
    category,
    gearId,
    show,
    sort,
    place,
    takenFrom,
    takenTo,
    activityId,
    albumId,
    dayKey,
    limit,
    offset
  }: Omit<
    GetGalleryMediaOptions,
    'maxId' | 'cursor' | 'includeTotal' | 'includeDays'
  > & { dayKey: GalleryDayKey; limit: number; offset?: number }
): Promise<string[]> => {
  const query = new URLSearchParams()
  query.set('ids_only', 'true')
  query.set('day_key', dayKey)
  query.set('limit', String(limit))
  if (offset !== undefined) query.set('offset', String(offset))
  if (subject !== undefined) query.set('subject', subject)
  const trimmedQ = q?.trim()
  if (trimmedQ) query.set('q', trimmedQ)
  if (category !== undefined) query.set('category', category)
  if (gearId !== undefined) query.set('gear_id', gearId)
  if (show !== undefined) query.set('show', show)
  if (sort !== undefined) query.set('sort', sort)
  if (place !== undefined) query.set('place', place)
  if (takenFrom !== undefined) query.set('taken_from', takenFrom)
  if (takenTo !== undefined) query.set('taken_to', takenTo)
  if (activityId !== undefined) query.set('activity_id', activityId)
  if (albumId !== undefined) query.set('album_id', albumId)
  const body = await readGallery<GalleryMediaIdsResponse>(
    galleryUrl(actorId, 'media', query),
    'Failed to load photos.'
  )
  return body.mediaIds
}

/** How many photos match (owner only): the media route with `limit=1`. */
export const countGalleryMedia = async (
  actorId: string,
  options: Omit<GetGalleryMediaOptions, 'maxId' | 'cursor' | 'limit'>
): Promise<number> =>
  (await getGalleryMedia(actorId, { ...options, limit: 1, includeTotal: true }))
    .total ?? 0

/** Owner only: the values the filter menus offer, for photos in `show`. */
export const getGalleryMediaFacets = async ({
  show
}: { show?: GalleryShow } = {}): Promise<GalleryMediaFacetsResponse> => {
  const query = new URLSearchParams()
  if (show !== undefined) query.set('show', show)
  const search = query.toString()
  return readGallery<GalleryMediaFacetsResponse>(
    `/api/v1/gallery/media/facets${search ? `?${search}` : ''}`,
    'Failed to load the photo filters.'
  )
}

export const getGallerySubjects = async (
  actorId: string
): Promise<GallerySubjectsResponse> =>
  readGallery<GallerySubjectsResponse>(
    galleryUrl(actorId, 'subjects'),
    'Failed to load subjects.'
  )

/** The account's life list, or null when it is not public. */
export const getGalleryLifeList = async (
  actorId: string
): Promise<GalleryLifeListResponse | null> =>
  readGalleryOrNull<GalleryLifeListResponse>(
    galleryUrl(actorId, 'life-list'),
    'Failed to load the life list.'
  )

/**
 * Which of the account's photos (`mediaIds`, at most
 * `GALLERY_LIFERS_MAX_MEDIA_IDS`) are a Lifer on its life list, or null when
 * its life list is not for this viewer (hidden, or no such account).
 */
export const getGalleryLifers = async (
  actorId: string,
  mediaIds: readonly string[]
): Promise<GalleryLifer[] | null> => {
  const query = new URLSearchParams()
  for (const id of mediaIds) query.append('media_ids[]', id)
  const response = await readGalleryOrNull<{
    lifers: GalleryLifer[]
    lifeListHidden?: boolean
  }>(galleryUrl(actorId, 'lifers', query), 'Failed to load Lifer tags.')
  if (!response || response.lifeListHidden) return null
  return response.lifers
}

/**
 * The account's map points, or null when the map is not public. The owner's
 * `previewPublic` asks for exactly what a logged-out visitor would get.
 */
export const getGalleryMap = async (
  actorId: string,
  { previewPublic }: { previewPublic?: boolean } = {}
): Promise<GalleryMapResponse | null> => {
  const query = new URLSearchParams()
  if (previewPublic) query.set('preview', 'public')
  return readGalleryOrNull<GalleryMapResponse>(
    galleryUrl(actorId, 'map', query),
    'Failed to load the map.'
  )
}

/**
 * Keeps uploaded media in the owner's gallery without a post (`media_ids` are
 * the ids `uploadAttachment` answered with). Resolves to the ids that were
 * added; one that is not the caller's, is already in a post, or is gone is left
 * out. Rejects when none could be added.
 */
export const addMediaToGallery = async (
  mediaIds: string[]
): Promise<string[]> => {
  const response = await fetch('/api/v1/gallery/media', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ media_ids: mediaIds })
  })
  if (!response.ok) {
    throw new Error(
      await parseApiError(response, 'Failed to add to your gallery.')
    )
  }
  const data = (await response.json()) as { media_ids: string[] }
  return data.media_ids
}
