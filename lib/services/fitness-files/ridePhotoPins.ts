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

type MarkedTrack = Array<Coordinate & { isHiddenByPrivacy: boolean }>

// Every recording of the post as the visitor's map trims it (they can switch
// the map to any of them): all samples, marked hidden where a privacy zone
// takes the start or finish away (the circles alone miss the stretch outside
// them that the trim also hides). Null when any completed recording's route
// data is not cached, or none has a route, so the caller can fail closed.
const loadMarkedTracks = async (
  database: Database,
  statusId: string,
  privacyLocations: FitnessPrivacyLocation[]
): Promise<MarkedTrack[] | null> => {
  const recordings = (
    await database.getFitnessFilesByStatus({ statusId })
  ).filter((file) => file.processingStatus === 'completed')
  const routeData = await Promise.all(
    recordings.map((recording) =>
      loadPreParsedRouteData(database, recording.id)
    )
  )
  const tracks: MarkedTrack[] = []
  for (const preParsed of routeData) {
    if (!preParsed) return null
    const samples = preParsed.routeSamples ?? []
    if (samples.length > 0) {
      tracks.push(annotatePointsWithPrivacy(samples, privacyLocations))
    }
  }
  return tracks.length > 0 ? tracks : null
}

// At or next to a hidden sample, as photo placing judges it: the sample
// nearest the point, on whichever recording comes closest, or either of its
// neighbours, is hidden. A point between the last hidden sample and the first
// shown one is on the hidden stretch's edge, whichever of the two it is nearer.
const isNearHiddenSample = (point: Coordinate, tracks: MarkedTrack[]) => {
  let nearestTrack: MarkedTrack | undefined
  let nearestIndex = 0
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const track of tracks) {
    for (let index = 0; index < track.length; index += 1) {
      const distance = getDistanceMeters(point, track[index])
      if (distance < nearestDistance) {
        nearestTrack = track
        nearestIndex = index
        nearestDistance = distance
      }
    }
  }
  const track = nearestTrack
  if (!track) return false
  return [nearestIndex - 1, nearestIndex, nearestIndex + 1].some(
    (index) => track[index]?.isHiddenByPrivacy
  )
}

/**
 * The places of the post's own photos that the viewer may see on the activity
 * map. The owner sees every photo with a stored place. Anyone else sees a
 * photo only where its public place is `exact` (the gallery's own rule:
 * precision, hidden locations, threatened species) and it is not near what
 * the owner's fitness privacy zones hide: not inside a zone, and not at or
 * next to a sample the zones trim from the start or finish of the post's
 * recording that passes closest. With zones set and a recording's route data not cached,
 * a visitor sees no pins.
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

  const tracks = await loadMarkedTracks(database, statusId, privacyLocations)
  if (!tracks) return []
  return exact.filter((pin) => {
    const point = { lat: pin.latitude, lng: pin.longitude }
    return (
      !isPointInsideAnyPrivacyLocation(point, privacyLocations) &&
      !isNearHiddenSample(point, tracks)
    )
  })
}
