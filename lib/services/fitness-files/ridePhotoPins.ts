import type { Database } from '@/lib/database/types'
import type { RidePhotoPin } from '@/lib/fitness/photoPins'
import { loadPreParsedRouteData } from '@/lib/services/fitness-files/fileRouteDataCache'
import {
  type FitnessPrivacyLocation,
  annotatePointsWithPrivacy,
  getDistanceMeters,
  getFitnessPrivacyLocations,
  isPointInsideAnyPrivacyLocation
} from '@/lib/services/fitness-files/privacy'
import { isPlaceablePhoto } from '@/lib/services/fitness-files/ridePhotoPlaces'
import { getPublicPlace } from '@/lib/services/gallery/publicMediaDetails'
import { EMPTY_MEDIA_DETAILS } from '@/lib/types/database/gallery'

interface Coordinate {
  lat: number
  lng: number
}

// The ride as the visitor's map trims it: every sample, marked hidden where a
// privacy zone takes the start or finish away (the circles alone miss the
// stretch outside them that the trim also hides).
const loadMarkedTrack = async (
  database: Database,
  statusId: string,
  privacyLocations: FitnessPrivacyLocation[]
): Promise<Array<Coordinate & { isHiddenByPrivacy: boolean }> | null> => {
  const files = await database.getFitnessFilesByStatus({ statusId })
  const ride = files.find(
    (file) => file.isPrimary !== false && file.processingStatus === 'completed'
  )
  if (!ride) return null
  const preParsed = await loadPreParsedRouteData(database, ride.id)
  const samples = preParsed?.routeSamples ?? []
  if (samples.length === 0) return null
  return annotatePointsWithPrivacy(samples, privacyLocations)
}

const isNearestSampleHidden = (
  point: Coordinate,
  track: Array<Coordinate & { isHiddenByPrivacy: boolean }>
) => {
  let nearest = track[0]
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const sample of track) {
    const distance = getDistanceMeters(point, sample)
    if (distance < nearestDistance) {
      nearest = sample
      nearestDistance = distance
    }
  }
  return nearest.isHiddenByPrivacy
}

/**
 * The places of the post's own photos that the viewer may see on the activity
 * map. The owner sees every photo with a stored place. Anyone else sees a
 * photo only where its public place is `exact` (the gallery's own rule:
 * precision, hidden locations, threatened species) and it is not near what
 * the owner's fitness privacy zones hide: not inside a zone, and not nearest
 * a stretch of the ride the zones trim from its start or finish. With zones
 * set and the ride's route data not cached, a visitor sees no pins.
 *
 * The caller has already decided the viewer may read the status.
 */
export const loadRidePhotoPins = async (
  database: Database,
  {
    statusId,
    ownerActorId,
    isOwner
  }: { statusId: string; ownerActorId: string; isOwner: boolean }
): Promise<RidePhotoPin[]> => {
  const photos = (await database.getAttachmentsWithMedia({ statusId })).filter(
    isPlaceablePhoto
  )
  if (photos.length === 0) return []

  const owner = await database.getActorFromId({ id: ownerActorId })
  const accountId = owner?.account?.id
  if (!accountId) return []
  const medias = await database.getMediaByIdsForAccount({
    mediaIds: photos.map((photo) => photo.mediaId as string),
    accountId
  })
  const mediaById = new Map(
    medias
      .filter((media) => media.actorId === ownerActorId)
      .map((media) => [media.id, media])
  )

  if (isOwner) {
    return photos.flatMap((photo) => {
      const details = mediaById.get(photo.mediaId as string)?.details
      if (
        typeof details?.placeLatitude !== 'number' ||
        typeof details.placeLongitude !== 'number'
      ) {
        return []
      }
      return [
        {
          attachmentId: photo.id,
          latitude: details.placeLatitude,
          longitude: details.placeLongitude
        }
      ]
    })
  }

  const [gallerySettings, fitnessSettings] = await Promise.all([
    database.getGallerySettings({ actorId: ownerActorId }),
    database.getFitnessSettings({
      actorId: ownerActorId,
      serviceType: 'general'
    })
  ])
  const exact = photos.flatMap((photo) => {
    const media = mediaById.get(photo.mediaId as string)
    if (!media) return []
    const place = getPublicPlace(
      { ...EMPTY_MEDIA_DETAILS, ...media.details },
      {
        hiddenLocations: gallerySettings.hiddenLocations,
        hideThreatenedPlaces: gallerySettings.hideThreatenedPlaces
      }
    )
    if (
      place?.precision !== 'exact' ||
      typeof place.latitude !== 'number' ||
      typeof place.longitude !== 'number'
    ) {
      return []
    }
    return [
      {
        attachmentId: photo.id,
        latitude: place.latitude,
        longitude: place.longitude
      }
    ]
  })

  const privacyLocations = getFitnessPrivacyLocations(fitnessSettings)
  if (exact.length === 0 || privacyLocations.length === 0) return exact

  const track = await loadMarkedTrack(database, statusId, privacyLocations)
  if (!track) return []
  return exact.filter((pin) => {
    const point = { lat: pin.latitude, lng: pin.longitude }
    return (
      !isPointInsideAnyPrivacyLocation(point, privacyLocations) &&
      !isNearestSampleHidden(point, track)
    )
  })
}
