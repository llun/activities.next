import {
  GalleryGear,
  GalleryGearKind,
  GallerySettings,
  MediaPlacePrecision,
  MediaSubjectCategory
} from '@/lib/types/database/gallery'
import type { Attachment } from '@/lib/types/domain/attachment'

// Entities the gallery routes send and `lib/client/gallery.ts` consumes. This
// module has no server-only imports: client components import these types.

/** A camera or lens as the web client consumes it. */
export interface GalleryGearEntity {
  id: string
  kind: GalleryGearKind
  name: string
  brand: string | null
  model: string | null
  productUrl: string | null
  retiredAt: number | null
  createdAt: number
}

export const toGalleryGearEntity = (gear: GalleryGear): GalleryGearEntity => ({
  id: gear.id,
  kind: gear.kind,
  name: gear.name,
  brand: gear.brand ?? null,
  model: gear.model ?? null,
  productUrl: gear.productUrl ?? null,
  retiredAt: gear.retiredAt ?? null,
  createdAt: gear.createdAt
})

/**
 * `GET/PUT /api/v1/gallery/settings`: the stored settings, flat, plus whether
 * the instance has alt text generation configured at all (which decides if the
 * auto-describe toggle and a Regenerate button can do anything).
 */
export type GallerySettingsEntity = GallerySettings & {
  altTextAvailable: boolean
  // Whether the composer can ask for subject suggestions at all, and the
  // model that answers.
  subjectSuggestionsAvailable: boolean
  subjectModel: string | null
  // The Admin › Network switches for GBIF and Nominatim. With species lookups
  // off, species-like subjects' places stay hidden while
  // `hideThreatenedPlaces` is on.
  speciesLookupsAvailable: boolean
  placeLookupsAvailable: boolean
  // Whether the photo editor can suggest an enhance at all (a vision model is
  // configured and the operator has not turned it off), and the model that
  // answers. The owner's own `photoEnhance` switch is separate.
  photoEnhanceAvailable: boolean
  photoEnhanceModel: string | null
}

/**
 * `GET /api/v1/gallery/media/:mediaId/details` — what anyone who may see the
 * post may learn about a photo. Never carries exact coordinates unless the
 * owner chose `exact` precision, and never carries gear unless the owner
 * shows it.
 */
/**
 * The subject as anyone who may see the post learns it. The GBIF key and the
 * taxonomy path are public species facts; the IUCN category, the lookup status
 * and the model's suggestions never appear here.
 */
export interface PublicSubjectEntity {
  name: string | null
  scientificName: string | null
  category: MediaSubjectCategory | null
  taxonKey: string | null
  taxonRank?: string | null
  // Kingdom to family names.
  taxonPath: string[] | null
}

export interface MediaPublicDetails {
  subject: PublicSubjectEntity | null
  takenAt: string | null
  camera: { name: string } | null
  lens: { name: string } | null
  exposure: {
    focalLengthMm: number | null
    aperture: number | null
    exposureTime: string | null
    iso: number | null
  } | null
  place: {
    name: string | null
    precision: MediaPlacePrecision | null
    // Absent for `country`, `hidden` and a place with no precision; rounded to
    // a ~5 km grid for `area`; exact only for `exact`.
    latitude?: number
    longitude?: number
    // ISO 3166-1 alpha-2, when a lookup found one. It discloses nothing the
    // name does not.
    countryCode: string | null
  } | null
  // When the owner last edited the photo (ISO 8601); null when it shows the
  // file it was uploaded as.
  editedAt: string | null
}

// ---------------------------------------------------------------------------
// Gallery section entities. Everything below is what the account-scoped
// gallery routes send and what the owner pages hand to client views. They are
// built only by `galleryProjection.ts`, which decides what leaves the server.
// ---------------------------------------------------------------------------

/** One photo or video in a gallery grid. */
export interface GalleryItemEntity {
  mediaId: string
  // `getClientStatusId` of the status behind `attachment` — always a status
  // the requesting audience may read. Null only for the owner's own media that
  // was added in Gallery and is not posted yet (`posted` is then false).
  statusId: string | null
  // The attachment row of that status (url, thumbnailUrl, width, height,
  // blurhash, name = alt text); feeds `Media` and `MediasModal`. For an
  // unposted media it is built from the media row, with the same shape.
  attachment: Attachment
  subject: PublicSubjectEntity | null
  // ISO 8601.
  takenAt: string | null
  // `id` is present only for the owner. Null for the public when the owner
  // does not show gear.
  camera: { id?: string; name: string } | null
  lens: { id?: string; name: string } | null
  exposure: MediaPublicDetails['exposure']
  // Owner only (omitted for everyone else): whether "Show in my gallery" is on.
  // False for a posted photo the owner hid from the gallery.
  inGallery?: boolean
  // Owner only: whether a post uses it. False for a photo added in Gallery
  // that only the owner can see.
  posted?: boolean
  // Owner only, and only when true: the post behind `attachment` still shows
  // an earlier file of a photo edited "Gallery only", while `attachment`
  // carries the live file. A focal point measured on the live file then stays
  // on the media row and never goes through that post.
  postShowsEarlierFile?: true
  // Owner only (omitted for everyone else): when the media was uploaded
  // (`medias.createdAt`), ISO 8601. What a tile's date falls back to without
  // `takenAt`.
  uploadedAt?: string | null
  // Owner only, on gallery media pages: how many of the owner's albums hold
  // the photo. Never sent to anyone else.
  albumCount?: number
  // The owner gets the stored place with coordinates whatever the precision;
  // everyone else gets `getPublicPlace`.
  place:
    | MediaPublicDetails['place']
    | {
        name: string | null
        precision: MediaPlacePrecision | null
        latitude: number | null
        longitude: number | null
        countryCode: string | null
      }
    | null
}

// ---------------------------------------------------------------------------
// Day keys and day stats (album picker step 3)
// ---------------------------------------------------------------------------

/**
 * The group a gallery photo is shown under. 'YYYY-MM-DD' (UTC day of
 * `takenAt`) for a dated photo under a date sort; 'uploaded:YYYY-MM-DD' (UTC
 * day of `createdAt`) for a dateless photo under a date sort and for every
 * photo under sort=uploaded. Same day rule as the Date taken filter: the day
 * of `medias.sortAt`.
 */
export type GalleryDayKey = string

export const UPLOADED_DAY_PREFIX = 'uploaded:'

const padUtc = (value: number, width = 2) => String(value).padStart(width, '0')

/** 'YYYY-MM-DD' in UTC from an ISO string or epoch ms; null when unparsable. */
export const toUtcDay = (
  value: string | number | null | undefined
): string | null => {
  if (value === null || value === undefined) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${padUtc(date.getUTCFullYear(), 4)}-${padUtc(
    date.getUTCMonth() + 1
  )}-${padUtc(date.getUTCDate())}`
}

export const toGalleryDayKey = (
  day: string,
  uploaded: boolean
): GalleryDayKey => (uploaded ? `${UPLOADED_DAY_PREFIX}${day}` : day)

const GALLERY_DAY_KEY_PATTERN = /^(uploaded:)?(\d{4}-\d{2}-\d{2})$/

/**
 * Parses a key; null unless it is `^(uploaded:)?\d{4}-\d{2}-\d{2}$` with a real
 * calendar date.
 */
export const parseGalleryDayKey = (
  key: string
): { day: string; uploaded: boolean } | null => {
  const match = GALLERY_DAY_KEY_PATTERN.exec(key)
  if (!match) return null
  const day = match[2]
  const [year, month, date] = day.split('-').map(Number)
  const utc = new Date(Date.UTC(year, month - 1, date))
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== date
  ) {
    return null
  }
  return { day, uploaded: match[1] === UPLOADED_DAY_PREFIX }
}

export interface GalleryDayStats {
  // Matches in the page's scope and filters that day (every page carries
  // full-day numbers).
  count: number
  // With `album_id`: how many of them are already in that album.
  inAlbum?: number
  // The day's most common place: the most-used raw spelling of the top
  // `toPlaceKey`; null when none.
  placeName: string | null
  // The countable activity with the most matching photos that day (step 2
  // attachment rule, no route map).
  activity: {
    id: string
    activityType: string | null
    distanceMeters: number | null
  } | null
}

export interface GalleryMediaPage {
  items: GalleryItemEntity[]
  // `uploaded` order: pass back as `max_id` for the next page; null on the
  // last page.
  nextMaxId: string | null
  // Date orders: pass back as `cursor` ("<sortAt ms>:<mediaId>").
  nextCursor?: string | null
  // Owner, first page only: every match.
  total?: number
  // Owner, first page, with `album_id`: matches already in that album.
  inAlbumTotal?: number
  // Owner, `include_days=true`: the days present in this page, keyed by
  // `GalleryDayKey`.
  days?: Record<GalleryDayKey, GalleryDayStats>
}

export interface GalleryMediaIdsResponse {
  mediaIds: string[]
}

export interface GallerySubjectEntry {
  key: string
  name: string | null
  scientificName: string | null
  category: MediaSubjectCategory | null
  taxonKey: string | null
  taxonPath: string[] | null
  // The countries of the subject's photos, most photos first. Only from places
  // the viewer is shown, so a withheld place adds no country.
  countryCodes: string[]
  count: number
  // ISO 8601; the capture date, or the upload date when there is none.
  firstSeenAt: string | null
  lastSeenAt: string | null
  // The newest photo of the subject.
  cover: GalleryItemEntity
}

// A subject whose category is unknown is grouped under `unidentified`.
export type GallerySubjectGroupCategory = MediaSubjectCategory | 'unidentified'

export interface GallerySubjectsResponse {
  // In `MEDIA_SUBJECT_CATEGORIES` order, `unidentified` last; subjects in a
  // group newest first. Empty groups are left out.
  groups: {
    category: GallerySubjectGroupCategory
    subjects: GallerySubjectEntry[]
  }[]
  // Photos and videos with no subject name at all.
  unidentifiedCount: number
  // Distinct countries over every photo's place the viewer is shown; null when
  // no such place has a country code (the stat is then left out, not 0).
  countryCount: number | null
  // The index scan stopped at `GALLERY_AGGREGATE_ROW_CEILING`; counts are a
  // lower bound.
  truncated: boolean
}

/** The picture a life list row shows: the subject's first sighting. */
export interface GalleryLifeListPhoto {
  url: string
  // The photo's own description, or null when it has none.
  alt: string | null
  focus?: { x: number; y: number } | null
}

export type GalleryLifeListEntry = Omit<GallerySubjectEntry, 'cover'> & {
  taxonRank?: string | null
  identificationLevel?: 'species' | 'group' | 'unknown'
  coverMediaId: string
  // Server only (`getGalleryLifers`): the photo of the first sighting.
  firstMediaId?: string | null
  // Only on a list asked for with `withFirstPhotos`: the photo of the first
  // sighting the viewer may see, or null when there is no picture to show
  // without a cover (sensitive, behind a content warning, a video with no
  // thumbnail).
  firstPhoto?: GalleryLifeListPhoto | null
  // The place name of the earliest photo that has one the viewer is shown.
  firstPlaceName: string | null
  // The country code of the earliest photo that has one the viewer is shown.
  firstCountryCode?: string | null
  // Only on a list filtered to a year: the subject's first sighting ever, in
  // any country, falls in that year.
  isNew?: boolean
}

/** A photo that is the first sighting of a species on the life list. */
export interface GalleryLifer {
  mediaId: string
  /** The species' number on the list, as the life list table numbers it. */
  number: number
  key: string
  name: string | null
  scientificName: string | null
  /** The species page, or null when another row already has its address. */
  path: string | null
}

// A life list narrowed to one UTC year and/or one country (the owner's Life
// list page). Null fields mean "all".
export interface GalleryLifeListFilter {
  year: number | null
  country: string | null
}

export interface GalleryLifeListFilters extends GalleryLifeListFilter {
  // Every year and country code with a sighting on the unfiltered list,
  // newest year first and codes in code order.
  years: number[]
  countries: string[]
  // Confirmed species on the filtered list whose first sighting ever falls in
  // the picked year; 0 with no year.
  newSpecies: number
}

export interface GalleryIdentificationCounts {
  species: number
  groups: number
  unknown: number
}

export interface GalleryLifeListResponse {
  // Optional for clients reading a server that predates rank classification.
  counts?: GalleryIdentificationCounts
  countsByCategory?: Partial<
    Record<MediaSubjectCategory, GalleryIdentificationCounts>
  >
  // Number of named entries, not photos.
  total: number
  byCategory: Partial<Record<MediaSubjectCategory, number>>
  // Oldest first-seen first. Landscapes and unnamed media are left out.
  entries: GalleryLifeListEntry[]
  truncated: boolean
  // Only when the list was asked for with a filter (the owner's page).
  filters?: GalleryLifeListFilters
}

export type GalleryMapPrecision = MediaPlacePrecision | null

// `not-shown`: the precision never reaches the public map. `not-public-post`:
// every post using the photo is followers-only, direct or otherwise not public.
// `threatened-species`: a species-like subject not cleared as not threatened,
// while the owner hides threatened species' places. `in-hidden-location`:
// inside one of the owner's hidden locations.
export type GalleryMapPublicState =
  | 'shown-exact'
  | 'shown-area'
  | 'not-shown'
  | 'not-public-post'
  | 'threatened-species'
  | 'in-hidden-location'

export interface GalleryMapPoint {
  mediaId: string
  // Null for the owner's unposted media.
  statusId: string | null
  latitude: number
  longitude: number
  // The public only ever gets `area` (snapped) and `exact`.
  precision: GalleryMapPrecision
  // Owner only: what the public map does with this point.
  publicState?: GalleryMapPublicState
  subjectName: string | null
  placeName: string | null
  countryCode: string | null
  thumbnailUrl: string | null
  takenAt: string | null
  statusSensitive?: boolean
}

export interface GalleryMapResponse {
  // Newest media first; never ordered by coordinate.
  points: GalleryMapPoint[]
  // Distinct countries over `points`; null when no point has one.
  countryCount: number | null
  truncated: boolean
}

export interface GalleryGearUsageEntity {
  // Gallery photos and videos taken with the gear.
  photoCount: number
  // Of `photoCount`, the videos.
  videoCount: number
  // Distinct countries of those items (owner-only, so the stored codes); null
  // when none has a country code.
  countryCount: number | null
  // Epoch milliseconds, over every posted photo with the gear.
  firstUsedAt: number | null
  lastUsedAt: number | null
}

export type GalleryGearWithUsageEntity = GalleryGearEntity &
  GalleryGearUsageEntity

/** The subviews the profile Gallery tab offers. */
export const GALLERY_SUBVIEWS = [
  'subjects',
  'recent',
  'albums',
  'map',
  'life-list'
] as const
export type GallerySubview = (typeof GALLERY_SUBVIEWS)[number]

const normalizeSubjectText = (value: string | null | undefined): string =>
  (value ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('en-US')

/** The one identity of a place name, used to group and filter ('' for blank). */
export const toPlaceKey = (name: string | null | undefined): string =>
  normalizeSubjectText(name)

export interface GallerySpeciesFacet {
  key: string
  name: string | null
  scientificName: string | null
  category: MediaSubjectCategory | null
  count: number
}
// `name`: the most-used raw spelling.
export interface GalleryPlaceFacet {
  name: string
  count: number
}
// `month`: 'YYYY-MM' (UTC of sortAt).
export interface GalleryMonthFacet {
  month: string
  count: number
}
export interface GalleryActivityFacet {
  id: string
  activityType: string | null
  // ISO
  startTime: string | null
  distanceMeters: number | null
  placeName: string | null
  count: number
}
export interface GalleryMediaFacetsResponse {
  // Every photo in the `show` scope ("Any place 1,284").
  total: number
  // Count desc, then name; unidentified left out.
  species: GallerySpeciesFacet[]
  // Count desc, then name; blank names left out.
  places: GalleryPlaceFacet[]
  noPlaceCount: number
  // Newest first.
  months: GalleryMonthFacet[]
  // startTime desc, null last.
  activities: GalleryActivityFacet[]
  notFromActivityCount: number
}

/**
 * The one identity of a subject, used to group, count and filter. A scientific
 * name wins (`sci:alcedo atthis`), so "Kingfisher" and "Common Kingfisher"
 * with the same binomial are one species; otherwise the common name
 * (`name:red fox`). Null when the media names no subject.
 *
 * Grouping happens in JS on purpose: SQLite's `lower()` folds ASCII only, so a
 * SQL GROUP BY would split "Ébène" from "ébène" on one backend and not the
 * other.
 */
export const toSubjectKey = (
  subject:
    | {
        name?: string | null
        scientificName?: string | null
      }
    | null
    | undefined
): string | null => {
  if (!subject) return null
  const scientificName = normalizeSubjectText(subject.scientificName)
  if (scientificName) return `sci:${scientificName}`
  const name = normalizeSubjectText(subject.name)
  if (name) return `name:${name}`
  return null
}
