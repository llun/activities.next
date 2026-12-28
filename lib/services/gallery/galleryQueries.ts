import type {
  GalleryDayStatsRows,
  GalleryIndexRow,
  GalleryMediaCursor,
  GalleryMediaFilters,
  GalleryMediaRow
} from '@/lib/database/domains/gallery/types'
import { toMediaRowId } from '@/lib/database/domains/media/rows'
import { Database } from '@/lib/database/types'
import {
  parseAlbumCursor,
  toAlbumCursorString
} from '@/lib/services/gallery/galleryAlbumQueries'
import {
  type GalleryAudience,
  PUBLIC_GALLERY_AUDIENCE
} from '@/lib/services/gallery/galleryAudience'
import type {
  GalleryIdentificationCounts,
  GalleryLifer
} from '@/lib/services/gallery/galleryEntities'
import {
  GalleryDayKey,
  GalleryDayStats,
  GalleryItemEntity,
  GalleryLifeListEntry,
  GalleryLifeListFilter,
  GalleryLifeListFilters,
  GalleryLifeListPhoto,
  GalleryLifeListResponse,
  GalleryMapResponse,
  GalleryMediaIdsResponse,
  GalleryMediaPage,
  GallerySubjectEntry,
  GallerySubjectGroupCategory,
  GallerySubjectsResponse,
  toGalleryDayKey,
  toPlaceKey,
  toSubjectKey,
  toUtcDay
} from '@/lib/services/gallery/galleryEntities'
import {
  getSmallPictureUrl,
  isCoveredAttachment
} from '@/lib/services/gallery/galleryPicture'
import {
  GalleryPlaceSettings,
  GalleryProjectionViewer,
  getGalleryGearIdsToResolve,
  toGalleryItemEntity,
  toGalleryMapPoint,
  toGalleryProjectionViewer,
  toGalleryRowAttachment
} from '@/lib/services/gallery/galleryProjection'
import { getLifeListSpeciesPaths } from '@/lib/services/gallery/gallerySpecies'
import {
  getPublicPlace,
  toCountryCode
} from '@/lib/services/gallery/publicMediaDetails'
import { identifyTaxonRank } from '@/lib/services/gallery/taxonRanks'
import {
  GALLERY_FILTER_NONE,
  GalleryMediaSort,
  GallerySettings,
  GalleryShow,
  MEDIA_SUBJECT_CATEGORIES,
  MediaSubjectCategory
} from '@/lib/types/database/gallery'

// The gallery's read services, shared by the owner pages (which call them with
// `OWNER_GALLERY_AUDIENCE`) and the account-scoped API routes (which pass the
// requesting viewer's audience). Each loads the owner's settings once, reads
// rows through the scoped database methods, resolves gear names in one batch
// and projects through `galleryProjection.ts`.
//
// Subjects and the life list scan the owner's whole index in keyset batches
// and fold each row into per-subject totals in JS, keyed by `toSubjectKey`, so
// both backends agree on what one subject is (the viewer's place also needs
// per-row `getPublicPlace`). Only a scan with rows left past the row ceiling
// answers `truncated: true`. The map is a separate render cap on its points.

// shortcut: one request folds at most this many rows; past it Subjects and the
// life list say `truncated`. Upgrade to stored per-subject totals when a
// gallery nears it.
export const GALLERY_AGGREGATE_ROW_CEILING = 100_000
export const GALLERY_INDEX_BATCH = 1000
// The most points the map renders; past it the map says `truncated: true`.
export const GALLERY_MAP_POINT_CAP = 5000
// Index windows (or short reads) one page request may scan before it answers
// with what it has and a cursor to continue from.
export const MAX_INDEX_WINDOWS = 3

type GalleryQueryDatabase = Pick<
  Database,
  | 'getGallerySettings'
  | 'getGalleryGearNamesByIds'
  | 'getGalleryMedia'
  | 'getGalleryMediaByIds'
  | 'getGalleryMediaIndex'
  | 'getGalleryMapRows'
  | 'getGalleryAlbumItemSets'
  | 'countGalleryMedia'
  | 'getGalleryDayStats'
  | 'getGalleryMediaIds'
>

interface GalleryQueryBase {
  database: GalleryQueryDatabase
  // The gallery's owner: a local actor.
  owner: { id: string }
  audience: GalleryAudience
}

export interface GetGalleryMediaPageParams extends GalleryQueryBase {
  maxId?: string
  limit: number
  // Words to match (owner and visitors; the place name only for the owner).
  query?: string
  subjectKey?: string
  category?: MediaSubjectCategory
  // Owner only. Anyone else asking gets an empty page; the routes answer 422
  // before it gets here.
  gearId?: string
  // Owner only: which posted media to list (default `in_gallery`, the
  // gallery). Ignored for every other audience, which only ever sees the
  // gallery.
  show?: GalleryShow
  sort?: GalleryMediaSort
  cursor?: string
  // Owner only: restrict the page to one GalleryDayKey.
  dayKey?: GalleryDayKey
  place?: string
  takenFrom?: string
  takenTo?: string
  activityId?: string
  albumId?: string
  includeTotal?: boolean
  // Owner only: ask for per-day stats (`days`) on each page.
  includeDays?: boolean
}

export const projectRows = async (
  database: Pick<GalleryQueryDatabase, 'getGalleryGearNamesByIds'>,
  rows: GalleryMediaRow[],
  audience: GalleryAudience,
  settings: GallerySettings
): Promise<Map<string, GalleryItemEntity>> => {
  const viewer = toGalleryProjectionViewer(audience)
  const gearIds = getGalleryGearIdsToResolve(rows, { viewer, settings })
  const gearNames =
    gearIds.length > 0
      ? await database.getGalleryGearNamesByIds({ ids: gearIds })
      : {}
  return new Map(
    rows.map((row) => [
      row.media.id,
      toGalleryItemEntity(row, { viewer, settings, gearNames })
    ])
  )
}

const normalizePageLimit = (limit: number): number =>
  Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1

// 'YYYY-MM-DD' shifted by whole UTC days; null when unparsable.
const shiftUtcDay = (day: string, deltaDays: number): string | null => {
  const date = new Date(`${day}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return null
  date.setUTCDate(date.getUTCDate() + deltaDays)
  return toUtcDay(date.getTime())
}

// The query filters of a media page and of an `ids_only` read, built the same
// way: the shared filters pass through, the owner-only ones only for the
// owner.
const toGalleryMediaFilters = ({
  isOwner,
  subjectKey,
  category,
  place,
  takenFrom,
  takenTo,
  activityId,
  query
}: {
  isOwner: boolean
  subjectKey?: string
  category?: MediaSubjectCategory
  place?: string
  takenFrom?: string
  takenTo?: string
  activityId?: string
  query?: string
}): GalleryMediaFilters => {
  const placeKey = isOwner
    ? place === GALLERY_FILTER_NONE
      ? ''
      : place !== undefined
        ? toPlaceKey(place)
        : undefined
    : undefined

  const mappedActivityId = isOwner
    ? activityId === GALLERY_FILTER_NONE
      ? null
      : activityId !== undefined
        ? activityId
        : undefined
    : undefined

  return {
    ...(query ? { query } : null),
    ...(subjectKey !== undefined ? { subjectKey } : null),
    ...(category !== undefined ? { category } : null),
    ...(placeKey !== undefined ? { placeKey } : null),
    ...(isOwner && takenFrom !== undefined ? { takenFrom } : null),
    ...(isOwner && takenTo !== undefined ? { takenTo } : null),
    ...(mappedActivityId !== undefined
      ? { activityId: mappedActivityId }
      : null)
  }
}

// The day stats rows of the days a page spans, reduced to the `days` map: one
// entry per GalleryDayKey with the day's full count, its in-album count, its
// most common place and its busiest countable activity. Every tie is broken
// by a stable comparison (never row order), so SQLite and PostgreSQL — whose
// grouped rows may arrive in different orders — reduce to the same `days`.
export const reduceGalleryDayStats = (
  stats: GalleryDayStatsRows,
  sort: GalleryMediaSort,
  hasAlbum: boolean
): Record<GalleryDayKey, GalleryDayStats> => {
  const keyOf = (day: string, dateless: boolean): GalleryDayKey =>
    toGalleryDayKey(day, sort === 'uploaded' || dateless)

  interface PlaceEntry {
    total: number
    spellings: Map<string, number>
  }
  interface DayEntry {
    count: number
    inAlbum: number
    places: Map<string, PlaceEntry>
    activities: Map<
      string,
      {
        activityType: string | null
        distanceMeters: number | null
        count: number
        startTime: number | null
      }
    >
  }
  const days = new Map<GalleryDayKey, DayEntry>()
  const dayOf = (key: GalleryDayKey): DayEntry => {
    let entry = days.get(key)
    if (!entry) {
      entry = {
        count: 0,
        inAlbum: 0,
        places: new Map(),
        activities: new Map()
      }
      days.set(key, entry)
    }
    return entry
  }

  for (const row of stats.places) {
    const entry = dayOf(keyOf(row.day, row.dateless))
    entry.count += row.count
    if (hasAlbum && row.inAlbum !== null) entry.inAlbum += row.inAlbum
    if (row.placeName === null || toPlaceKey(row.placeName) === '') continue
    const placeKey = toPlaceKey(row.placeName)
    const place = entry.places.get(placeKey) ?? {
      total: 0,
      spellings: new Map<string, number>()
    }
    place.total += row.count
    place.spellings.set(
      row.placeName,
      (place.spellings.get(row.placeName) ?? 0) + row.count
    )
    entry.places.set(placeKey, place)
  }

  for (const row of stats.activities) {
    const entry = dayOf(keyOf(row.day, row.dateless))
    const activity = entry.activities.get(row.fitnessFileId) ?? {
      activityType: row.activityType,
      distanceMeters: row.totalDistanceMeters,
      count: 0,
      startTime: row.activityStartTime
    }
    activity.count += row.count
    if (
      row.activityStartTime !== null &&
      (activity.startTime === null ||
        row.activityStartTime < activity.startTime)
    ) {
      activity.startTime = row.activityStartTime
    }
    entry.activities.set(row.fitnessFileId, activity)
  }

  const result: Record<GalleryDayKey, GalleryDayStats> = {}
  for (const [key, entry] of days) {
    // The place key with the most photos (ties: the code-unit-first
    // normalised key), shown as its most-used raw spelling (ties: the
    // code-unit-first spelling).
    let bestPlaceKey: string | null = null
    let bestPlace: PlaceEntry | null = null
    let bestPlaceTotal = -1
    for (const [placeKey, place] of entry.places) {
      if (
        place.total > bestPlaceTotal ||
        (place.total === bestPlaceTotal &&
          (bestPlaceKey === null || placeKey < bestPlaceKey))
      ) {
        bestPlaceKey = placeKey
        bestPlaceTotal = place.total
        bestPlace = place
      }
    }
    let placeName: string | null = null
    if (bestPlace) {
      let bestSpelling: string | null = null
      let bestSpellingCount = -1
      for (const [spelling, count] of bestPlace.spellings) {
        if (
          count > bestSpellingCount ||
          (count === bestSpellingCount &&
            (bestSpelling === null || spelling < bestSpelling))
        ) {
          bestSpellingCount = count
          bestSpelling = spelling
        }
      }
      placeName = bestSpelling
    }

    // The activity with the most photos that day (ties: earliest start, then
    // id).
    const beats = (
      act: { count: number; startTime: number | null; id: string },
      best: { count: number; startTime: number | null; id: string }
    ): boolean => {
      if (act.count !== best.count) return act.count > best.count
      const actStart = act.startTime ?? Number.POSITIVE_INFINITY
      const bestStart = best.startTime ?? Number.POSITIVE_INFINITY
      if (actStart !== bestStart) return actStart < bestStart
      return act.id < best.id
    }
    let activity: GalleryDayStats['activity'] = null
    let best: { count: number; startTime: number | null; id: string } | null =
      null
    for (const [id, act] of entry.activities) {
      if (best && !beats({ ...act, id }, best)) continue
      best = { ...act, id }
      activity = {
        id,
        activityType: act.activityType,
        distanceMeters: act.distanceMeters
      }
    }

    result[key] = {
      count: entry.count,
      ...(hasAlbum ? { inAlbum: entry.inAlbum } : null),
      placeName,
      activity
    }
  }
  return result
}

export const getGalleryMediaPage = async ({
  database,
  owner,
  audience,
  maxId,
  limit,
  subjectKey,
  category,
  gearId,
  show: requestedShow,
  sort,
  cursor,
  dayKey,
  place,
  takenFrom,
  takenTo,
  activityId,
  albumId,
  includeTotal,
  includeDays,
  query
}: GetGalleryMediaPageParams): Promise<GalleryMediaPage> => {
  const empty: GalleryMediaPage = { items: [], nextMaxId: null }
  const pageSize = normalizePageLimit(limit)
  const viewer = toGalleryProjectionViewer(audience)
  const isOwner = viewer === 'owner'
  if (gearId !== undefined && !isOwner) return empty

  const show = isOwner ? requestedShow : undefined
  const effectiveSort: GalleryMediaSort = isOwner
    ? (sort ?? 'uploaded')
    : 'uploaded'
  const effectiveCursor = isOwner ? cursor : undefined
  const effectiveAlbumId = isOwner ? albumId : undefined
  const effectiveIncludeTotal = isOwner ? Boolean(includeTotal) : false

  const filters = toGalleryMediaFilters({
    isOwner,
    subjectKey,
    category,
    place,
    takenFrom,
    takenTo,
    activityId,
    query
  })

  const isDateSort =
    effectiveSort === 'taken_desc' || effectiveSort === 'taken_asc'

  let currentCursor: GalleryMediaCursor | undefined
  if (isDateSort) {
    if (effectiveCursor !== undefined) {
      const parsed = parseAlbumCursor(effectiveCursor)
      if (!parsed) return empty
      currentCursor = parsed
    }
  } else {
    if (maxId !== undefined && toMediaRowId(maxId) === null) return empty
  }

  const settings = await database.getGallerySettings({ actorId: owner.id })

  let currentMaxId: string | undefined = !isDateSort ? maxId : undefined
  let resumeAfterCursor: GalleryMediaCursor | null = null
  let resumeAfterMaxId: string | null = null
  const rows: GalleryMediaRow[] = []

  for (let reads = 0; reads < MAX_INDEX_WINDOWS; reads += 1) {
    const batch = await database.getGalleryMedia({
      actorId: owner.id,
      audience,
      sort: effectiveSort,
      cursor: isDateSort ? currentCursor : undefined,
      dayKey: isOwner ? dayKey : undefined,
      maxId: !isDateSort ? currentMaxId : undefined,
      limit: pageSize + 1 - rows.length,
      gearId,
      show,
      filters
    })
    if (batch.length === 0) break
    rows.push(...batch)
    if (rows.length > pageSize) break

    const last = batch[batch.length - 1]
    if (isDateSort) {
      // Date orders skip NULL sortAt rows; never page on a made-up key.
      if (last.sortAt == null) break
      currentCursor = {
        key: last.sortAt,
        mediaId: Number(last.media.id)
      }
    } else {
      currentMaxId = last.media.id
    }

    if (reads === MAX_INDEX_WINDOWS - 1) {
      if (isDateSort) {
        resumeAfterCursor = currentCursor ?? null
      } else {
        resumeAfterMaxId = currentMaxId ?? null
      }
    }
  }

  const hasMore = rows.length > pageSize
  const pageRows = rows.slice(0, pageSize)
  const items = await projectRows(database, pageRows, audience, settings)

  let counts: Map<string, number> | null = null
  if (isOwner && pageRows.length > 0) {
    const sets = await database.getGalleryAlbumItemSets({
      actorId: owner.id,
      mediaIds: pageRows.map((row) => row.media.id)
    })
    counts = new Map<string, number>()
    for (const set of sets) {
      for (const id of set.mediaIds) {
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
  }

  let nextMaxId: string | null
  let nextCursor: string | null | undefined

  if (isDateSort) {
    nextMaxId = null
    const lastRow = pageRows[pageRows.length - 1]
    if (hasMore) {
      nextCursor =
        lastRow.sortAt != null
          ? toAlbumCursorString({
              key: lastRow.sortAt,
              mediaId: Number(lastRow.media.id)
            })
          : null
    } else {
      nextCursor = resumeAfterCursor
        ? toAlbumCursorString(resumeAfterCursor)
        : null
    }
  } else {
    nextMaxId = hasMore
      ? pageRows[pageRows.length - 1].media.id
      : resumeAfterMaxId
  }

  let total: number | undefined
  let inAlbumTotal: number | undefined

  if (effectiveIncludeTotal) {
    const countResult = await database.countGalleryMedia({
      actorId: owner.id,
      audience,
      show,
      gearId,
      filters,
      albumId: effectiveAlbumId,
      sort: effectiveSort,
      // The same day bound the list applies, so a day-restricted page's
      // totals cover that day alone.
      dayKey: isOwner ? dayKey : undefined
    })
    total = countResult.total
    if (countResult.inAlbum !== null) {
      inAlbumTotal = countResult.inAlbum
    }
  }

  // Owner, `include_days=true`: full-day stats for the days this page spans
  // (a day spanning pages is answered twice with the same numbers; the client
  // merges by key).
  let days: Record<GalleryDayKey, GalleryDayStats> | undefined
  if (isOwner && includeDays && pageRows.length > 0) {
    // The page's day keys, by the rule the items are grouped with (see
    // `getGalleryDayKey`): dated photos by their camera day, dateless photos
    // — and every photo under sort=uploaded — by their upload day.
    const pageKeys = new Set(
      pageRows.flatMap((row) => {
        const item = items.get(row.media.id)
        if (!item) return []
        if (
          effectiveSort !== 'uploaded' &&
          item.takenAt !== null &&
          item.takenAt !== undefined
        ) {
          const day = toUtcDay(item.takenAt)
          if (day !== null) return [toGalleryDayKey(day, false)]
        }
        const uploadedDay = toUtcDay(item.uploadedAt ?? null)
        return uploadedDay !== null ? [toGalleryDayKey(uploadedDay, true)] : []
      })
    )
    const pageDays = pageRows
      .map((row) =>
        toUtcDay(effectiveSort === 'uploaded' ? row.uploadedAt : row.sortAt)
      )
      .filter((day): day is string => day !== null)
    if (pageDays.length > 0) {
      const fromDay = pageDays.reduce((a, b) => (b < a ? b : a))
      const toDay = pageDays.reduce((a, b) => (b > a ? b : a))
      const stats = await database.getGalleryDayStats({
        actorId: owner.id,
        audience,
        show,
        gearId,
        filters,
        sort: effectiveSort,
        // A dateless upload's sortAt is stamped up to a second before its
        // createdAt, so its upload day can sit one UTC day outside the
        // page's sortAt span; widen the bound by a day each side so the
        // read covers every day the page shows.
        fromDay: isDateSort ? (shiftUtcDay(fromDay, -1) ?? fromDay) : fromDay,
        toDay: isDateSort ? (shiftUtcDay(toDay, 1) ?? toDay) : toDay,
        ...(effectiveAlbumId !== undefined
          ? { albumId: effectiveAlbumId }
          : null)
      })
      const reduced = reduceGalleryDayStats(
        stats,
        effectiveSort,
        effectiveAlbumId !== undefined
      )
      // The widened bound also reads days the page does not show; keep only
      // the page's keys.
      days = Object.fromEntries(
        Object.entries(reduced).filter(([key]) => pageKeys.has(key))
      )
    }
  }

  return {
    items: pageRows.flatMap((row) => {
      const item = items.get(row.media.id)
      if (!item) return []
      if (counts) {
        return [{ ...item, albumCount: counts.get(item.mediaId) ?? 0 }]
      }
      return [item]
    }),
    nextMaxId,
    ...(nextCursor !== undefined ? { nextCursor } : null),
    ...(total !== undefined ? { total } : null),
    ...(inAlbumTotal !== undefined ? { inAlbumTotal } : null),
    ...(days ? { days } : null)
  }
}

export interface GetGalleryMediaIdsParams extends GalleryQueryBase {
  limit: number
  query?: string
  offset?: number
  subjectKey?: string
  category?: MediaSubjectCategory
  gearId?: string
  show?: GalleryShow
  sort?: GalleryMediaSort
  place?: string
  takenFrom?: string
  takenTo?: string
  activityId?: string
  // The GalleryDayKey of the day to read.
  dayKey: GalleryDayKey
  // Leave out photos this album of the owner already holds.
  excludeAlbumId?: string
}

// `ids_only`: one page of one day's matches in `sort` order, minus the album's
// members. Owner only; anyone else gets an empty list (the route answers 422).
export const getGalleryMediaIds = async ({
  database,
  owner,
  audience,
  limit,
  offset = 0,
  subjectKey,
  category,
  gearId,
  show,
  sort,
  place,
  takenFrom,
  takenTo,
  activityId,
  dayKey,
  excludeAlbumId,
  query
}: GetGalleryMediaIdsParams): Promise<GalleryMediaIdsResponse> => {
  const isOwner = toGalleryProjectionViewer(audience) === 'owner'
  if (!isOwner) return { mediaIds: [] }

  const filters = toGalleryMediaFilters({
    isOwner,
    subjectKey,
    category,
    place,
    takenFrom,
    takenTo,
    activityId,
    query
  })

  return {
    mediaIds: await database.getGalleryMediaIds({
      actorId: owner.id,
      audience,
      show,
      gearId,
      filters,
      sort: sort ?? 'uploaded',
      dayKey,
      limit,
      offset,
      ...(excludeAlbumId !== undefined ? { excludeAlbumId } : null)
    })
  }
}

/**
 * Scans the owner's whole index for the audience, newest first, in keyset
 * batches, handing each row to `onRow` and keeping none. Answers whether it
 * stopped at `GALLERY_AGGREGATE_ROW_CEILING` with rows left unread.
 */
const scanIndex = async (
  database: GalleryQueryDatabase,
  ownerId: string,
  audience: GalleryAudience,
  onRow: (row: GalleryIndexRow) => void
): Promise<boolean> => {
  let scanned = 0
  let maxId: string | undefined
  for (;;) {
    // One past the ceiling, so a gallery of exactly the ceiling is complete.
    const limit = Math.min(
      GALLERY_INDEX_BATCH,
      GALLERY_AGGREGATE_ROW_CEILING - scanned + 1
    )
    const batch = await database.getGalleryMediaIndex({
      actorId: ownerId,
      audience,
      limit,
      ...(maxId === undefined ? null : { maxId })
    })
    for (const row of batch) {
      if (scanned === GALLERY_AGGREGATE_ROW_CEILING) return true
      onRow(row)
      scanned += 1
    }
    if (batch.length < limit) return false
    maxId = batch[batch.length - 1].id
  }
}

interface ViewerPlace {
  name: string | null
  countryCode: string | null
}

/**
 * The place of an index row as the viewer is shown it: the stored one for the
 * owner, and `getPublicPlace` for everyone else. Every place-derived stat
 * (countries, the life list's "Where") is computed from this, so a place the
 * public projection withholds — a threatened species, a hidden location, a
 * `hidden` precision — contributes nothing a viewer could infer it from.
 */
type PlaceOf = (row: GalleryIndexRow) => ViewerPlace | null

const toPlaceOf = (
  viewer: GalleryProjectionViewer,
  settings: GalleryPlaceSettings
): PlaceOf => {
  if (viewer === 'owner') {
    return (row) =>
      row.placeName === null && row.placeCountryCode === null
        ? null
        : {
            name: row.placeName,
            countryCode: toCountryCode(row.placeCountryCode)
          }
  }
  return (row) => {
    const projected = getPublicPlace(row, {
      hiddenLocations: settings.hiddenLocations,
      hideThreatenedPlaces: settings.hideThreatenedPlaces
    })
    return projected
      ? { name: projected.name, countryCode: projected.countryCode }
      : null
  }
}

/** Distinct countries, or null when none is known (the stat is omitted). */
export const toCountryCount = (codes: Iterable<string | null>) => {
  const distinct = new Set<string>()
  for (const code of codes) if (code) distinct.add(code)
  return distinct.size > 0 ? distinct.size : null
}

const toIso = (time: number | null): string | null =>
  time === null || !Number.isFinite(time) ? null : new Date(time).toISOString()

// One subject's running totals while the index streams past, newest row first.
interface SubjectAccumulator {
  key: string
  name: string | null
  scientificName: string | null
  category: MediaSubjectCategory | null
  taxonKey: string | null
  taxonPath: string[] | null
  rank: string | null
  evidenceKey: string | null
  conflicting: boolean
  resolvedRank: boolean
  // Rows per country code.
  countries: Map<string, number>
  count: number
  first: number | null
  last: number | null
  coverMediaId: string
  // The photo of the first sighting (`first`): a Lifer tag's photo.
  firstMediaId: string | null
  firstPlaceName: string | null
  firstPlaceSeenAt: number | null
  // The code of the row `firstPlaceName` came from, so the two never name
  // different photos' places.
  firstPlaceCountryCode: string | null
  // The earliest code of any row, for a subject with no place name.
  firstCountryCode: string | null
  firstCountrySeenAt: number | null
}

// One subject's whole-list facts when the life list is filtered: they decide
// the year and country menus and the New tag, whatever the pick.
interface SubjectHistory {
  // The newest row's category, as `foldRow` picks it, so a subject named a
  // landscape adds no year or country.
  category: MediaSubjectCategory | null
  first: number | null
  years: Set<number>
  countries: Set<string>
}

/** The UTC year of a sighting time; dates on the page are shown in UTC. */
const toSightingYear = (time: number) => new Date(time).getUTCFullYear()

// Min and max are reduced here, over parsed times, never with SQL MIN/MAX over
// SQLite's mixed storage types.
const foldRow = (
  subject: SubjectAccumulator,
  row: GalleryIndexRow,
  place: ViewerPlace | null
) => {
  // The newest photo's naming wins; older spellings fill gaps.
  subject.name ??= row.subjectName
  subject.scientificName ??= row.subjectScientificName
  subject.category ??= row.subjectCategory
  subject.taxonKey ??= row.subjectTaxonKey
  subject.taxonPath ??= row.subjectTaxonPath
  const rank = row.subjectTaxonRank ?? null
  const key = row.subjectTaxonKey
  if (rank !== null) {
    if (subject.rank !== null && subject.rank !== rank)
      subject.conflicting = true
    subject.rank ??= rank
    if (row.subjectLookupStatus === 'resolved') subject.resolvedRank = true
  }
  if (key !== null) {
    if (subject.evidenceKey !== null && subject.evidenceKey !== key)
      subject.conflicting = true
    subject.evidenceKey ??= key
  }
  subject.count += 1
  const code = place?.countryCode
  if (code) subject.countries.set(code, (subject.countries.get(code) ?? 0) + 1)
  const seenAt = row.takenAt ?? row.createdAt
  if (!Number.isFinite(seenAt)) return
  // Rows are newest first, so `<=` lets an older row with the same time win.
  if (subject.first === null || seenAt <= subject.first) {
    subject.firstMediaId = row.id
  }
  if (subject.first === null || seenAt < subject.first) subject.first = seenAt
  if (subject.last === null || seenAt > subject.last) subject.last = seenAt
  const placeName = place?.name ?? null
  // Rows are newest first, so `<=` lets an older row with the same time win.
  if (
    placeName !== null &&
    (subject.firstPlaceSeenAt === null || seenAt <= subject.firstPlaceSeenAt)
  ) {
    subject.firstPlaceName = placeName
    subject.firstPlaceSeenAt = seenAt
    subject.firstPlaceCountryCode = code ?? null
  }
  if (
    code &&
    (subject.firstCountrySeenAt === null ||
      seenAt <= subject.firstCountrySeenAt)
  ) {
    subject.firstCountryCode = code
    subject.firstCountrySeenAt = seenAt
  }
}

const foldHistory = (
  history: SubjectHistory,
  row: GalleryIndexRow,
  place: ViewerPlace | null
) => {
  history.category ??= row.subjectCategory
  if (place?.countryCode) history.countries.add(place.countryCode)
  const seenAt = row.takenAt ?? row.createdAt
  if (!Number.isFinite(seenAt)) return
  history.years.add(toSightingYear(seenAt))
  if (history.first === null || seenAt < history.first) history.first = seenAt
}

const matchesLifeListFilter = (
  filter: GalleryLifeListFilter,
  row: GalleryIndexRow,
  place: ViewerPlace | null
) => {
  if (filter.country !== null && place?.countryCode !== filter.country) {
    return false
  }
  if (filter.year === null) return true
  const seenAt = row.takenAt ?? row.createdAt
  return Number.isFinite(seenAt) && toSightingYear(seenAt) === filter.year
}

const toLifeListEntry = (
  subject: SubjectAccumulator
): GalleryLifeListEntry => ({
  key: subject.key,
  name: subject.name,
  scientificName: subject.scientificName,
  category: subject.category,
  taxonKey: subject.taxonKey,
  taxonPath: subject.taxonPath,
  taxonRank: subject.conflicting ? null : subject.rank,
  identificationLevel: subject.conflicting
    ? 'unknown'
    : identifyTaxonRank(subject.rank, subject.resolvedRank ? 'resolved' : null),
  // Most rows first, then by code.
  countryCodes: [...subject.countries.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([code]) => code),
  count: subject.count,
  firstSeenAt: toIso(subject.first),
  lastSeenAt: toIso(subject.last),
  coverMediaId: subject.coverMediaId,
  firstMediaId: subject.firstMediaId,
  firstPlaceName: subject.firstPlaceName,
  firstCountryCode:
    subject.firstPlaceName !== null
      ? subject.firstPlaceCountryCode
      : subject.firstCountryCode
})

/**
 * Every subject of the owner's index as the viewer is shown it, keyed by
 * `toSubjectKey` (in the order first met, newest first), plus the
 * whole-gallery counts: unidentified rows and distinct countries over every
 * row.
 *
 * With a `filter`, only the rows it matches are summarized, and `histories`
 * holds every subject's whole-list facts (first sighting, years, countries)
 * from all rows.
 */
const summarizeSubjects = async (
  database: GalleryQueryDatabase,
  ownerId: string,
  audience: GalleryAudience,
  settings: GalleryPlaceSettings,
  filter?: GalleryLifeListFilter
) => {
  const placeOf = toPlaceOf(toGalleryProjectionViewer(audience), settings)
  const subjects = new Map<string, SubjectAccumulator>()
  const histories = new Map<string, SubjectHistory>()
  const countryCodes = new Set<string>()
  let unidentifiedCount = 0
  const truncated = await scanIndex(database, ownerId, audience, (row) => {
    const place = placeOf(row)
    if (place?.countryCode) countryCodes.add(place.countryCode)
    const key = toSubjectKey({
      name: row.subjectName,
      scientificName: row.subjectScientificName
    })
    if (!key) {
      unidentifiedCount += 1
      return
    }
    if (filter) {
      let history = histories.get(key)
      if (!history) {
        history = {
          category: null,
          first: null,
          years: new Set(),
          countries: new Set()
        }
        histories.set(key, history)
      }
      foldHistory(history, row, place)
      if (!matchesLifeListFilter(filter, row, place)) return
    }
    let subject = subjects.get(key)
    if (!subject) {
      subject = {
        key,
        name: null,
        scientificName: null,
        category: null,
        taxonKey: null,
        taxonPath: null,
        rank: null,
        evidenceKey: null,
        conflicting: false,
        resolvedRank: false,
        countries: new Map(),
        count: 0,
        first: null,
        last: null,
        coverMediaId: row.id,
        firstMediaId: null,
        firstPlaceName: null,
        firstPlaceSeenAt: null,
        firstPlaceCountryCode: null,
        firstCountryCode: null,
        firstCountrySeenAt: null
      }
      subjects.set(key, subject)
    }
    foldRow(subject, row, place)
  })
  return {
    entries: [...subjects.values()].map(toLifeListEntry),
    histories,
    unidentifiedCount,
    countryCount: toCountryCount(countryCodes),
    truncated
  }
}

export const getGallerySubjects = async ({
  database,
  owner,
  audience
}: GalleryQueryBase): Promise<GallerySubjectsResponse> => {
  const settings = await database.getGallerySettings({ actorId: owner.id })
  const {
    entries: summaries,
    unidentifiedCount,
    countryCount,
    truncated
  } = await summarizeSubjects(database, owner.id, audience, settings)

  const coverRows = await database.getGalleryMediaByIds({
    actorId: owner.id,
    audience,
    mediaIds: summaries.map((summary) => summary.coverMediaId)
  })
  const covers = await projectRows(database, coverRows, audience, settings)

  const byCategory = new Map<
    GallerySubjectGroupCategory,
    GallerySubjectEntry[]
  >()
  for (const {
    coverMediaId,
    firstPlaceName: _firstPlaceName,
    firstCountryCode: _firstCountryCode,
    firstMediaId: _firstMediaId,
    isNew: _isNew,
    taxonRank: _taxonRank,
    identificationLevel: _identificationLevel,
    ...summary
  } of summaries) {
    const cover = covers.get(coverMediaId)
    // The cover's post went away between the two reads; so has the subject's
    // newest photo, and the next read will show it with its new cover.
    if (!cover) continue
    const category = summary.category ?? 'unidentified'
    const list = byCategory.get(category) ?? []
    list.push({ ...summary, cover })
    byCategory.set(category, list)
  }

  const order: GallerySubjectGroupCategory[] = [
    ...MEDIA_SUBJECT_CATEGORIES,
    'unidentified'
  ]
  return {
    groups: order.flatMap((category) => {
      const subjects = byCategory.get(category)
      if (!subjects || subjects.length === 0) return []
      subjects.sort((a, b) => Number(b.cover.mediaId) - Number(a.cover.mediaId))
      return [{ category, subjects }]
    }),
    unidentifiedCount,
    countryCount,
    truncated
  }
}

interface GetGalleryLifeListParams extends GalleryQueryBase {
  // Narrows the list to a year and/or a country and adds `filters` (the
  // owner's page). Left out, the response is the plain whole list.
  filter?: GalleryLifeListFilter
  owner: { id: string; sensitizedAt?: number | null }
  // Adds `firstPhoto` to each entry, read for all rows at once.
  withFirstPhotos?: boolean
}

export const getGalleryLifeList = async ({
  withFirstPhotos = false,
  ...params
}: GetGalleryLifeListParams): Promise<GalleryLifeListResponse> => {
  const list = await buildGalleryLifeList(params)
  const photos = withFirstPhotos
    ? await getFirstPhotos(params, list.entries)
    : null
  return {
    ...list,
    // The media id of the first sighting stays on the server: posts ask for
    // their own photos' tags (`getGalleryLifers`).
    entries: list.entries.map(({ firstMediaId, ...entry }) =>
      photos
        ? {
            ...entry,
            firstPhoto: (firstMediaId && photos.get(firstMediaId)) || null
          }
        : entry
    )
  }
}

/**
 * The first-sighting pictures of a life list by media id, read in one go
 * through the same audience the list was built for. A photo that must not be
 * shown bare is left out, for the owner too, and reads the same as one that has
 * no picture.
 */
const getFirstPhotos = async (
  { database, owner, audience }: GetGalleryLifeListParams,
  entries: readonly GalleryLifeListEntry[]
): Promise<Map<string, GalleryLifeListPhoto>> => {
  const mediaIds = entries.flatMap(({ firstMediaId }) => firstMediaId ?? [])
  // A moderator marked everything this account posts as sensitive.
  if (mediaIds.length === 0 || owner.sensitizedAt) return new Map()
  const rows = await database.getGalleryMediaByIds({
    actorId: owner.id,
    audience,
    mediaIds
  })
  const photos = new Map<string, GalleryLifeListPhoto>()
  for (const row of rows) {
    const attachment = toGalleryRowAttachment(row)
    const url = getSmallPictureUrl(attachment)
    if (!url || isCoveredAttachment(attachment)) continue
    photos.set(row.media.id, {
      url,
      alt: attachment.name?.trim() || null,
      ...(attachment.focus ? { focus: attachment.focus } : {})
    })
  }
  return photos
}

/**
 * Which of `mediaIds` are a Lifer photo on the owner's life list as the
 * audience sees it: the first sighting of a confirmed species. The list holds
 * only photos the audience may see, so a media id they may not see, or one
 * that is not the owner's, is never answered. A list cut short by the row
 * ceiling has no numbers, so it gives no tags.
 */
export const getGalleryLifers = async ({
  mediaIds,
  ...params
}: GalleryQueryBase & {
  owner: { id: string; username: string; domain: string }
  mediaIds: readonly string[]
}): Promise<GalleryLifer[]> => {
  const wanted = new Set(mediaIds)
  if (wanted.size === 0) return []
  // Most photos in a timeline name no subject: read the asked photos first,
  // through the same audience, and skip the whole-gallery scan when none of
  // them could be a Lifer.
  const asked = await params.database.getGalleryMediaByIds({
    actorId: params.owner.id,
    audience: params.audience,
    mediaIds: [...wanted]
  })
  const couldBeLifer = asked.some((row) =>
    toSubjectKey({
      name: row.media.details?.subjectName,
      scientificName: row.media.details?.subjectScientificName
    })
  )
  if (!couldBeLifer) return []
  const list = await buildGalleryLifeList(params)
  if (list.truncated || !list.counts) return []
  const handle = `@${params.owner.username}@${params.owner.domain}`
  const paths = getLifeListSpeciesPaths(list.entries, handle)
  const lifers: GalleryLifer[] = []
  let number = 0
  for (const entry of list.entries) {
    if (entry.identificationLevel !== 'species') continue
    number++
    if (!entry.firstMediaId || !wanted.has(entry.firstMediaId)) continue
    lifers.push({
      mediaId: entry.firstMediaId,
      number,
      key: entry.key,
      name: entry.name,
      scientificName: entry.scientificName,
      path: paths.get(entry.key) ?? null
    })
  }
  return lifers
}

const buildGalleryLifeList = async ({
  database,
  owner,
  audience,
  filter
}: GetGalleryLifeListParams): Promise<GalleryLifeListResponse> => {
  const settings = await database.getGallerySettings({ actorId: owner.id })
  const {
    entries: summaries,
    histories,
    truncated
  } = await summarizeSubjects(database, owner.id, audience, settings, filter)

  const isNewInYear = (key: string) => {
    // Past the row ceiling the oldest rows were never read, so a first
    // sighting ever is not known: no New tags rather than wrong ones.
    if (!filter || filter.year === null || truncated) return false
    const first = histories.get(key)?.first ?? null
    return first !== null && toSightingYear(first) === filter.year
  }

  // A landscape is not a species. A subject with no key never reaches here.
  // A filtered row takes its category (bird, landscape, ...) from every row,
  // as the whole list does, so a pick never shows a subject the whole list
  // leaves out, or files one under another category.
  const entries: GalleryLifeListEntry[] = summaries
    .map((entry) =>
      filter
        ? {
            ...entry,
            category: histories.get(entry.key)?.category ?? entry.category
          }
        : entry
    )
    .filter((entry) => entry.category !== 'landscape')
    .map(({ firstCountryCode, ...entry }) =>
      // The plain list (the profile tab and the public API) keeps its shape.
      !filter
        ? entry
        : {
            ...entry,
            firstCountryCode,
            ...(filter.year !== null
              ? {
                  isNew:
                    entry.identificationLevel === 'species' &&
                    isNewInYear(entry.key)
                }
              : null)
          }
    )
    .sort((a, b) => {
      if (a.firstSeenAt !== b.firstSeenAt) {
        if (a.firstSeenAt === null) return 1
        if (b.firstSeenAt === null) return -1
        return a.firstSeenAt < b.firstSeenAt ? -1 : 1
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    })

  const byCategory: Partial<Record<MediaSubjectCategory, number>> = {}
  const counts: GalleryIdentificationCounts = {
    species: 0,
    groups: 0,
    unknown: 0
  }
  const countsByCategory: Partial<
    Record<MediaSubjectCategory, GalleryIdentificationCounts>
  > = {}
  for (const entry of entries) {
    const bucket =
      entry.identificationLevel === 'species'
        ? 'species'
        : entry.identificationLevel === 'group'
          ? 'groups'
          : 'unknown'
    counts[bucket]++
    if (!entry.category) continue
    const categoryCounts = (countsByCategory[entry.category] ??= {
      species: 0,
      groups: 0,
      unknown: 0
    })
    categoryCounts[bucket]++
    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1
  }

  return {
    total: entries.length,
    byCategory,
    entries,
    truncated,
    counts,
    countsByCategory,
    ...(filter
      ? {
          filters: toLifeListFilters(
            filter,
            histories,
            entries.filter((entry) => entry.isNew).length
          )
        }
      : null)
  }
}

const toLifeListFilters = (
  filter: GalleryLifeListFilter,
  histories: Map<string, SubjectHistory>,
  newSpecies: number
): GalleryLifeListFilters => {
  const years = new Set<number>()
  const countries = new Set<string>()
  for (const history of histories.values()) {
    if (history.category === 'landscape') continue
    for (const year of history.years) years.add(year)
    for (const code of history.countries) countries.add(code)
  }
  return {
    year: filter.year,
    country: filter.country,
    years: [...years].sort((a, b) => b - a),
    countries: [...countries].sort(),
    newSpecies
  }
}

export const getGalleryMapPoints = async ({
  database,
  owner,
  audience
}: GalleryQueryBase): Promise<GalleryMapResponse> => {
  const [settings, rows] = await Promise.all([
    database.getGallerySettings({ actorId: owner.id }),
    database.getGalleryMapRows({
      actorId: owner.id,
      audience,
      limit: GALLERY_MAP_POINT_CAP + 1
    })
  ])
  const viewer = toGalleryProjectionViewer(audience)

  // The owner's rows say what the public map does with each point, and only
  // the public query knows which media sit on a public post.
  const publicMediaIds =
    viewer === 'owner'
      ? new Set(
          (
            await database.getGalleryMapRows({
              actorId: owner.id,
              audience: PUBLIC_GALLERY_AUDIENCE,
              limit: GALLERY_MAP_POINT_CAP + 1
            })
          ).map((row) => row.id)
        )
      : undefined

  const points = rows.slice(0, GALLERY_MAP_POINT_CAP).flatMap((row) => {
    const point = toGalleryMapPoint(row, { viewer, settings, publicMediaIds })
    return point ? [point] : []
  })
  return {
    points,
    // From the points as projected, so a withheld point adds no country.
    countryCount: toCountryCount(points.map((point) => point.countryCode)),
    truncated: rows.length > GALLERY_MAP_POINT_CAP
  }
}
