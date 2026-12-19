import type { Database } from '@/lib/database/types'
import {
  type PhotoPlacement,
  type PhotoPlacementTrack,
  placePhotoOnTrack,
  toPhotoPlacementTrack
} from '@/lib/fitness/photoPlacement'
import { loadPreParsedRouteData } from '@/lib/services/fitness-files/fileRouteDataCache'
import {
  type FitnessPrivacyLocation,
  annotatePointsWithPrivacy,
  getFitnessPrivacyLocations,
  isPointInsideAnyPrivacyLocation
} from '@/lib/services/fitness-files/privacy'
import { publishPlaceLookup } from '@/lib/services/gallery/lookups/publishLookups'
import {
  MEDIA_PLACE_PRECISIONS,
  type MediaPlacePrecision
} from '@/lib/types/database/gallery'
import type { Attachment } from '@/lib/types/domain/attachment'

/**
 * Why the ride cannot place photos yet, or `ready`.
 * - `no_ride`: the post has no finished activity of its own.
 * - `not_ready`: the activity's route data is not cached yet. Opening the
 *   activity page caches it (its map reads the route data), so the panel asks
 *   again once the map has loaded.
 * - `no_timestamps`: the recording has no GPS samples with a time.
 */
export type RidePhotoTrackState =
  'ready' | 'no_ride' | 'not_ready' | 'no_timestamps'

export interface RidePhotoCandidate {
  mediaId: string
  attachmentId: string
  previewUrl: string
  // Epoch milliseconds of EXIF `DateTimeOriginal`, as stored.
  takenAt: number
  cameraGearId: string | null
  // A precision the owner already chose without coordinates (with a typed
  // place name, say): saving never discloses more than it.
  placePrecision: MediaPlacePrecision | null
}

export interface RidePhotoPlaces {
  trackState: RidePhotoTrackState
  // The post's own photos that have a time and no place: the only ones the
  // panel offers to place. A photo with its own location is left alone.
  photos: RidePhotoCandidate[]
  // The offset last saved for the camera most of these photos came from;
  // null when that camera has none (or the photos name no camera).
  rememberedClockOffsetSeconds: number | null
  track: PhotoPlacementTrack | null
  privacyLocations: FitnessPrivacyLocation[]
}

export interface PlacedRidePhoto {
  candidate: RidePhotoCandidate
  placement: PhotoPlacement
}

// Whole hours a camera kept in local time without an EXIF offset can be off
// by: its local time is read as UTC, and time zones run from UTC-12 to UTC+14.
const SUGGESTION_HOURS = 14
// 0, +1, -1, +2, -2, ...: the first best is the smallest shift.
const SUGGESTION_OFFSETS = [
  0,
  ...Array.from({ length: SUGGESTION_HOURS }, (_, index) => [
    (index + 1) * 3_600,
    -(index + 1) * 3_600
  ]).flat()
]

const PRECISION_ORDER: readonly MediaPlacePrecision[] = MEDIA_PLACE_PRECISIONS

// The one that discloses less: `hidden` < `country` < `area` < `exact`.
const stricterPrecision = (
  first: MediaPlacePrecision,
  second: MediaPlacePrecision | null
): MediaPlacePrecision =>
  second !== null &&
  PRECISION_ORDER.indexOf(second) < PRECISION_ORDER.indexOf(first)
    ? second
    : first

// The post's own photos: images with a media row, never the route map.
export const isPlaceablePhoto = (attachment: Attachment) =>
  Boolean(attachment.mediaId) &&
  !attachment.isRouteMap &&
  attachment.mediaType.startsWith('image/')

const loadTrack = async (
  database: Database,
  statusId: string,
  privacyLocations: FitnessPrivacyLocation[]
): Promise<{
  trackState: RidePhotoTrackState
  track: PhotoPlacementTrack | null
}> => {
  const files = await database.getFitnessFilesByStatus({ statusId })
  const ride = files.find(
    (file) => file.isPrimary !== false && file.processingStatus === 'completed'
  )
  if (!ride) return { trackState: 'no_ride', track: null }

  const preParsed = await loadPreParsedRouteData(database, ride.id)
  if (!preParsed) return { trackState: 'not_ready', track: null }

  // Marked on the whole recording, as the map marks it, before the untimed
  // samples are dropped.
  const track = toPhotoPlacementTrack(
    annotatePointsWithPrivacy(preParsed.routeSamples ?? [], privacyLocations)
  )
  if (track.samples.length === 0) {
    return { trackState: 'no_timestamps', track: null }
  }
  return { trackState: 'ready', track }
}

/**
 * Everything the owner's "place photos on this ride" panel and its save need:
 * the post's unplaced photos, the ride's timed track (privacy zones marked)
 * and the camera's remembered clock offset. The caller has already checked
 * that `actorId` owns the status.
 */
export const loadRidePhotoPlaces = async (
  database: Database,
  {
    statusId,
    actorId,
    accountId
  }: { statusId: string; actorId: string; accountId: string }
): Promise<RidePhotoPlaces> => {
  const privacyLocations = getFitnessPrivacyLocations(
    await database.getFitnessSettings({ actorId, serviceType: 'general' })
  )
  const [{ trackState, track }, attachments] = await Promise.all([
    loadTrack(database, statusId, privacyLocations),
    database.getAttachmentsWithMedia({ statusId })
  ])

  const photoAttachments = attachments.filter(isPlaceablePhoto)
  const medias =
    photoAttachments.length > 0
      ? await database.getMediaByIdsForAccount({
          mediaIds: photoAttachments.map(
            (attachment) => attachment.mediaId as string
          ),
          accountId
        })
      : []
  const mediaById = new Map(medias.map((media) => [media.id, media]))

  const photos: RidePhotoCandidate[] = []
  for (const attachment of photoAttachments) {
    const media = mediaById.get(attachment.mediaId as string)
    const details = media?.details
    // Another account's media on this post (it cannot happen through the
    // composer) or one already placed is not offered.
    if (!media || media.actorId !== actorId || !details) continue
    if (typeof details.takenAt !== 'number') continue
    if (details.placeLatitude !== null || details.placeLongitude !== null) {
      continue
    }
    photos.push({
      mediaId: media.id,
      attachmentId: attachment.id,
      previewUrl: attachment.thumbnailUrl ?? attachment.url,
      takenAt: details.takenAt,
      cameraGearId: details.cameraGearId,
      placePrecision: details.placePrecision
    })
  }

  return {
    trackState,
    photos,
    rememberedClockOffsetSeconds: await getRememberedClockOffset(
      database,
      actorId,
      photos
    ),
    track,
    privacyLocations
  }
}

/** The camera most of the photos came from; on a tie, the first photo's. */
export const getMajorityCameraId = (
  photos: Pick<RidePhotoCandidate, 'cameraGearId'>[]
): string | null => {
  const counts = new Map<string, number>()
  for (const photo of photos) {
    if (!photo.cameraGearId) continue
    counts.set(photo.cameraGearId, (counts.get(photo.cameraGearId) ?? 0) + 1)
  }
  const top = Math.max(0, ...counts.values())
  return (
    photos.find(
      (photo) => photo.cameraGearId && counts.get(photo.cameraGearId) === top
    )?.cameraGearId ?? null
  )
}

const getRememberedClockOffset = async (
  database: Database,
  actorId: string,
  photos: RidePhotoCandidate[]
): Promise<number | null> => {
  const cameraId = getMajorityCameraId(photos)
  if (cameraId === null) return null

  const gear = await database.getGalleryGear({ id: cameraId, actorId })
  return gear?.kind === 'camera' && typeof gear.clockOffsetSeconds === 'number'
    ? gear.clockOffsetSeconds
    : null
}

/** Each photo's place on the ride at one clock offset. */
export const placeRidePhotos = (
  places: Pick<RidePhotoPlaces, 'photos' | 'track' | 'privacyLocations'>,
  clockOffsetSeconds: number
): PlacedRidePhoto[] =>
  places.photos.map((candidate) => {
    if (!places.track) {
      return { candidate, placement: { status: 'unknown' } }
    }
    const placement = placePhotoOnTrack(
      places.track,
      candidate.takenAt,
      clockOffsetSeconds
    )
    if (
      placement.status === 'placed' &&
      !placement.isHiddenByPrivacy &&
      isPointInsideAnyPrivacyLocation(
        { lat: placement.latitude, lng: placement.longitude },
        places.privacyLocations
      )
    ) {
      return { candidate, placement: { ...placement, isHiddenByPrivacy: true } }
    }
    return { candidate, placement }
  })

/**
 * For a camera kept in local time without an EXIF offset: the whole-hour
 * shift that puts the most photos on the ride, preferring the smallest shift.
 * Null when no shift puts any photo on it.
 */
export const suggestClockOffsetSeconds = (
  places: Pick<RidePhotoPlaces, 'photos' | 'track'>
): number | null => {
  const { track, photos } = places
  if (!track || photos.length === 0) return null
  let best: { offset: number; placed: number } | null = null
  for (const offset of SUGGESTION_OFFSETS) {
    const placed = photos.filter(
      (photo) =>
        placePhotoOnTrack(track, photo.takenAt, offset).status === 'placed'
    ).length
    if (placed > 0 && (!best || placed > best.placed)) {
      best = { offset, placed }
    }
  }
  return best?.offset ?? null
}

export interface SaveRidePhotoPlacesResult {
  placed: PlacedRidePhoto[]
  skipped: PlacedRidePhoto[]
}

/**
 * Remembers the offset on each camera the photos came from, then writes the
 * place of every photo that lands on the ride, with the owner's default place
 * precision (or the photo's own, when that is stricter), or `hidden` inside a
 * fitness privacy zone. A photo that lands before or after the ride is left as
 * it is.
 *
 * The photos were read as unplaced by `loadRidePhotoPlaces` in the same
 * request; a place the owner sets in that instant is overwritten, a window
 * `updateMedia` has no condition to close.
 */
export const saveRidePhotoPlaces = async (
  database: Database,
  {
    places,
    clockOffsetSeconds,
    actorId,
    accountId,
    mediaIds
  }: {
    places: RidePhotoPlaces
    clockOffsetSeconds: number
    actorId: string
    accountId: string
    // Only these photos, when given: the ones the owner saw in the panel, by
    // `medias` id or by attachment id.
    mediaIds?: string[]
  }
): Promise<SaveRidePhotoPlacesResult> => {
  const wanted = mediaIds ? new Set(mediaIds) : null
  const batch = {
    ...places,
    photos: places.photos.filter(
      (photo) =>
        !wanted || wanted.has(photo.mediaId) || wanted.has(photo.attachmentId)
    )
  }
  const settings = await database.getGallerySettings({ actorId })
  const result: SaveRidePhotoPlacesResult = { placed: [], skipped: [] }

  // Remembered first: the lookups below can run inside this request (with no
  // queue), and a request cut off among them must still keep the offset.
  const cameraIds = new Set(
    batch.photos
      .map((photo) => photo.cameraGearId)
      .filter((id): id is string => Boolean(id))
  )
  for (const id of cameraIds) {
    await database.setGalleryGearClockOffset({
      id,
      actorId,
      clockOffsetSeconds
    })
  }

  for (const item of placeRidePhotos(batch, clockOffsetSeconds)) {
    const { placement, candidate } = item
    if (placement.status !== 'placed') {
      result.skipped.push(item)
      continue
    }
    const placePrecision: MediaPlacePrecision = placement.isHiddenByPrivacy
      ? 'hidden'
      : stricterPrecision(
          settings.defaultPlacePrecision,
          candidate.placePrecision
        )
    const updated = await database.updateMedia({
      mediaId: candidate.mediaId,
      accountId,
      details: {
        placeLatitude: placement.latitude,
        placeLongitude: placement.longitude,
        placePrecision
      }
    })
    if (!updated) {
      // Deleted or no longer this account's meanwhile: nothing was written.
      result.skipped.push({ candidate, placement: { status: 'unknown' } })
      continue
    }
    // `fresh`: an earlier place of this photo, since cleared, must not reuse
    // that lookup's job id (see publishLookups).
    await publishPlaceLookup({
      mediaId: candidate.mediaId,
      latitude: placement.latitude,
      longitude: placement.longitude,
      fresh: true
    })
    result.placed.push(item)
  }

  return result
}
