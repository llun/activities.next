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
import type { MediaPlacePrecision } from '@/lib/types/database/gallery'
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
}

export interface RidePhotoPlaces {
  trackState: RidePhotoTrackState
  // The post's own photos that have a time and no place: the only ones the
  // panel offers to place. A photo with its own location is left alone.
  photos: RidePhotoCandidate[]
  // The offset last saved for the camera most of these photos came from.
  rememberedClockOffsetSeconds: number | null
  track: PhotoPlacementTrack | null
  privacyLocations: FitnessPrivacyLocation[]
}

export interface PlacedRidePhoto {
  candidate: RidePhotoCandidate
  placement: PhotoPlacement
}

// Whole hours a camera kept in local time without an EXIF offset can be off
// by: the widest gap between two time zones is 26 hours.
const SUGGESTION_HOURS = 14

const isPlaceablePhoto = (attachment: Attachment) =>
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
      cameraGearId: details.cameraGearId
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

const getRememberedClockOffset = async (
  database: Database,
  actorId: string,
  photos: RidePhotoCandidate[]
): Promise<number | null> => {
  const counts = new Map<string, number>()
  for (const photo of photos) {
    if (!photo.cameraGearId) continue
    counts.set(photo.cameraGearId, (counts.get(photo.cameraGearId) ?? 0) + 1)
  }
  if (counts.size === 0) return null

  const gears = await database.getGalleryGearsByActor({ actorId })
  let best: { offset: number; count: number } | null = null
  for (const gear of gears) {
    const count = counts.get(gear.id)
    if (!count || typeof gear.clockOffsetSeconds !== 'number') continue
    if (!best || count > best.count) {
      best = { offset: gear.clockOffsetSeconds, count }
    }
  }
  return best?.offset ?? null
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
  places: Pick<RidePhotoPlaces, 'photos' | 'track' | 'privacyLocations'>
): number | null => {
  if (!places.track || places.photos.length === 0) return null
  let best: { offset: number; placed: number } | null = null
  for (let step = 0; step <= SUGGESTION_HOURS * 2; step += 1) {
    // 0, +1, -1, +2, -2, ...: the first best is the smallest shift.
    const hours = step % 2 === 1 ? (step + 1) / 2 : step === 0 ? 0 : -step / 2
    const offset = hours * 60 * 60
    const placed = places.photos.filter(
      (photo) =>
        placePhotoOnTrack(
          places.track as PhotoPlacementTrack,
          photo.takenAt,
          offset
        ).status === 'placed'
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
 * Writes the place of every photo that lands on the ride, with the owner's
 * default place precision, or `hidden` inside a fitness privacy zone, then
 * remembers the offset on each camera the photos came from. A photo that
 * lands before or after the ride is left as it is.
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
    // Only these photos, when given: the ones the owner saw in the panel.
    mediaIds?: string[]
  }
): Promise<SaveRidePhotoPlacesResult> => {
  const wanted = mediaIds ? new Set(mediaIds) : null
  const batch = {
    ...places,
    photos: places.photos.filter(
      (photo) => !wanted || wanted.has(photo.mediaId)
    )
  }
  const settings = await database.getGallerySettings({ actorId })
  const result: SaveRidePhotoPlacesResult = { placed: [], skipped: [] }

  for (const item of placeRidePhotos(batch, clockOffsetSeconds)) {
    const { placement, candidate } = item
    if (placement.status !== 'placed') {
      result.skipped.push(item)
      continue
    }
    const placePrecision: MediaPlacePrecision = placement.isHiddenByPrivacy
      ? 'hidden'
      : settings.defaultPlacePrecision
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
      result.skipped.push(item)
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
  return result
}
