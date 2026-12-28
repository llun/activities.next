import { getConfig } from '@/lib/config'
import type {
  GalleryMapRow,
  GalleryMediaRow
} from '@/lib/database/domains/gallery/types'
import type { GalleryAudience } from '@/lib/services/gallery/galleryAudience'
import {
  GalleryItemEntity,
  GalleryMapPoint,
  GalleryMapPublicState
} from '@/lib/services/gallery/galleryEntities'
import {
  PublicPlace,
  PublicPlaceInput,
  getPublicPlace,
  toCountryCode,
  toExposureEntity,
  toSubjectEntity,
  toTakenAtIso
} from '@/lib/services/gallery/publicMediaDetails'
import { isPlaceWithheldForThreat } from '@/lib/services/gallery/threatenedSpecies'
import { getMediaFileUrl } from '@/lib/services/medias/mediaFileUrl'
import {
  EMPTY_MEDIA_DETAILS,
  GallerySettings,
  MediaDetailsRecord
} from '@/lib/types/database/gallery'
import type { Attachment } from '@/lib/types/domain/attachment'
import { getClientStatusId } from '@/lib/utils/publicId'

// The client id of the status a row is shown through; null for the owner's
// Gallery additions, which no status uses.
const toRowStatusId = (row: {
  statusId: string | null
  statusPublicId: string | null
}): string | null =>
  row.statusId === null
    ? null
    : getClientStatusId({ id: row.statusId, publicId: row.statusPublicId })

/**
 * The attachment an unposted media is shown through. There is no attachment row
 * (no post wrote one), so it is built from the stored `medias` row the way a
 * post would snapshot it: the same urls, placeholder and focal point, `name` =
 * the alt text. `statusId` is empty — nothing carries it past the entity.
 */
const toUnpostedAttachment = (media: GalleryMediaRow['media']): Attachment => {
  const host = getConfig().host
  return {
    id: `media-${media.id}`,
    actorId: media.actorId,
    statusId: '',
    type: 'Document',
    mediaType: media.original.mimeType,
    url: getMediaFileUrl(host, media.original.path),
    ...(media.original.metaData.width
      ? { width: media.original.metaData.width }
      : {}),
    ...(media.original.metaData.height
      ? { height: media.original.metaData.height }
      : {}),
    ...(media.original?.metaData?.pages && media.original.metaData.pages > 1
      ? { pages: media.original.metaData.pages }
      : {}),
    name: media.description ?? '',
    mediaId: media.id,
    blurhash: media.blurhash ?? null,
    focus: media.focus ?? null,
    thumbnailUrl: media.thumbnail
      ? getMediaFileUrl(host, media.thumbnail.path)
      : null,
    createdAt: 0,
    updatedAt: 0
  }
}

/** The attachment a gallery row is shown through, posted or not. */
export const toGalleryRowAttachment = (row: GalleryMediaRow): Attachment =>
  row.attachment === null
    ? toUnpostedAttachment(row.media)
    : {
        ...row.attachment,
        // The attachment row snapshots the media's geometry but not its frame
        // count; the media row is right here, so the photo editor can still
        // tell an animated image from a still one.
        ...(row.media.original?.metaData?.pages &&
        row.media.original.metaData.pages > 1
          ? { pages: row.media.original.metaData.pages }
          : {})
      }

// The ONLY place that decides what of a gallery row leaves the server. The
// database layer decides which rows a viewer may see at all; this decides how
// much of each one they learn. Everything public goes through
// `getPublicPlace`, so the place rules (threatened species, precision,
// snapping, hidden locations) are the same here, on the map and in the details
// endpoint.

/** The settings every public place decision needs. */
export type GalleryPlaceSettings = Pick<
  GallerySettings,
  'hiddenLocations' | 'hideThreatenedPlaces'
>

export type GalleryProjectionViewer = 'owner' | 'public'

/** `owner` only for the owner audience; every viewer gets the public view. */
export const toGalleryProjectionViewer = (
  audience: GalleryAudience
): GalleryProjectionViewer => (audience?.kind === 'owner' ? 'owner' : 'public')

export interface GalleryItemProjectionContext {
  viewer: GalleryProjectionViewer
  settings: Pick<GallerySettings, 'showGear'> & GalleryPlaceSettings
  // `id -> name` from `getGalleryGearNamesByIds`; a missing id (deleted gear)
  // projects as no gear.
  gearNames: Record<string, string>
}

/**
 * The gear ids whose names a page of rows needs: none for the public when the
 * owner hides gear, so not even a lookup depends on them.
 */
export const getGalleryGearIdsToResolve = (
  rows: GalleryMediaRow[],
  ctx: Pick<GalleryItemProjectionContext, 'viewer' | 'settings'>
): string[] => {
  if (ctx.viewer !== 'owner' && !ctx.settings.showGear) return []
  const ids = new Set<string>()
  for (const { media } of rows) {
    if (media.details?.cameraGearId) ids.add(media.details.cameraGearId)
    if (media.details?.lensGearId) ids.add(media.details.lensGearId)
  }
  return [...ids]
}

const getDetails = (row: { media: GalleryMediaRow['media'] }) => ({
  ...EMPTY_MEDIA_DETAILS,
  ...row.media.details
})

const toOwnerPlace = (
  details: MediaDetailsRecord
): GalleryItemEntity['place'] => {
  const { placeName, placePrecision, placeLatitude, placeLongitude } = details
  if (
    placeName === null &&
    placePrecision === null &&
    placeLatitude === null &&
    placeLongitude === null
  ) {
    return null
  }
  return {
    name: placeName,
    precision: placePrecision,
    latitude: placeLatitude,
    longitude: placeLongitude,
    countryCode: toCountryCode(details.placeCountryCode)
  }
}

export const toGalleryItemEntity = (
  row: GalleryMediaRow,
  ctx: GalleryItemProjectionContext
): GalleryItemEntity => {
  const details = getDetails(row)
  const isOwner = ctx.viewer === 'owner'
  const showGear = isOwner || ctx.settings.showGear

  const toGear = (id: string | null) => {
    if (!showGear || !id) return null
    const name = ctx.gearNames[id]
    if (!name) return null
    // Gear ids are the owner's own bookkeeping; nobody else is ever sent one.
    return isOwner ? { id, name } : { name }
  }

  return {
    mediaId: row.media.id,
    statusId: toRowStatusId(row),
    attachment: toGalleryRowAttachment(row),
    subject: toSubjectEntity(details),
    takenAt: toTakenAtIso(details.takenAt),
    camera: toGear(details.cameraGearId),
    lens: toGear(details.lensGearId),
    exposure: showGear ? toExposureEntity(details.exposure) : null,
    // Gallery membership is the owner's own bookkeeping.
    ...(isOwner
      ? {
          inGallery: details.inGallery,
          posted: row.statusId !== null,
          ...(row.postShowsEarlierFile
            ? { postShowsEarlierFile: true as const }
            : {}),
          uploadedAt:
            row.uploadedAt == null || !Number.isFinite(row.uploadedAt)
              ? null
              : new Date(row.uploadedAt).toISOString()
        }
      : {}),
    place: isOwner
      ? toOwnerPlace(details)
      : getPublicPlace(details, {
          hiddenLocations: ctx.settings.hiddenLocations,
          hideThreatenedPlaces: ctx.settings.hideThreatenedPlaces
        })
  }
}

export interface GalleryMapProjectionContext {
  viewer: GalleryProjectionViewer
  settings: GalleryPlaceSettings
  /**
   * Owner only: the ids of the media a logged-out visitor can reach through a
   * public post. A map row outside it is marked `not-public-post`.
   */
  publicMediaIds?: ReadonlySet<string>
}

/**
 * Every field the public place rule reads, copied explicitly from a map row.
 * No `EMPTY_MEDIA_DETAILS` spread: `PublicPlaceInput` makes each field
 * required, so a field the row stops carrying is a compile error rather than a
 * silent "no subject" that would disclose a threatened species' point.
 */
export const toPublicPlaceInput = (row: GalleryMapRow): PublicPlaceInput => ({
  placeName: row.placeName,
  placePrecision: row.placePrecision,
  placeLatitude: row.latitude,
  placeLongitude: row.longitude,
  placeCountryCode: row.placeCountryCode,
  placeNameSource: row.placeNameSource,
  subjectName: row.subjectName,
  subjectScientificName: row.subjectScientificName,
  subjectCategory: row.subjectCategory,
  subjectTaxonKey: row.subjectTaxonKey,
  subjectIucnCategory: row.subjectIucnCategory,
  subjectLookupStatus: row.subjectLookupStatus
})

/**
 * A point the public map would show for this row, or null. Only `area`
 * (snapped to the grid) and `exact` precision ever appear, and only when
 * neither the stored nor the disclosed point is in a hidden location.
 * `country`, `hidden` and an unset precision never become a point.
 */
const toPublicMapLocation = (
  row: GalleryMapRow,
  settings: GalleryMapProjectionContext['settings']
): (PublicPlace & { latitude: number; longitude: number }) | null => {
  if (row.placePrecision !== 'area' && row.placePrecision !== 'exact') {
    return null
  }
  const place = getPublicPlace(toPublicPlaceInput(row), {
    hiddenLocations: settings.hiddenLocations,
    hideThreatenedPlaces: settings.hideThreatenedPlaces
  })
  if (!place || place.latitude === undefined || place.longitude === undefined) {
    return null
  }
  return { ...place, latitude: place.latitude, longitude: place.longitude }
}

const getPublicState = (
  row: GalleryMapRow,
  { settings, publicMediaIds }: GalleryMapProjectionContext
): GalleryMapPublicState => {
  if (row.placePrecision !== 'area' && row.placePrecision !== 'exact') {
    return 'not-shown'
  }
  if (publicMediaIds && !publicMediaIds.has(row.id)) return 'not-public-post'
  if (
    isPlaceWithheldForThreat(toPublicPlaceInput(row), {
      hideThreatenedPlaces: settings.hideThreatenedPlaces
    })
  ) {
    return 'threatened-species'
  }
  if (!toPublicMapLocation(row, settings)) return 'in-hidden-location'
  return row.placePrecision === 'exact' ? 'shown-exact' : 'shown-area'
}

// An unposted media is shown from its stored files: the thumbnail, or the
// original when that is an image.
const toUnpostedThumbnail = (row: GalleryMapRow): string | null => {
  const host = getConfig().host
  if (row.file.thumbnailPath) {
    return getMediaFileUrl(host, row.file.thumbnailPath)
  }
  return row.file.mimeType.startsWith('image/')
    ? getMediaFileUrl(host, row.file.path)
    : null
}

/**
 * The owner gets every stored point exactly, marked with what the public map
 * does with it. Anyone else gets `toPublicMapLocation` or nothing.
 */
export const toGalleryMapPoint = (
  row: GalleryMapRow,
  ctx: GalleryMapProjectionContext
): GalleryMapPoint | null => {
  const base = {
    mediaId: row.id,
    statusId: toRowStatusId(row),
    subjectName: row.subjectName,
    thumbnailUrl:
      row.statusId === null ? toUnpostedThumbnail(row) : row.thumbnailUrl,
    takenAt: toTakenAtIso(row.takenAt),
    ...(row.statusSensitive ? { statusSensitive: true } : {})
  }

  if (ctx.viewer === 'owner') {
    return {
      ...base,
      latitude: row.latitude,
      longitude: row.longitude,
      precision: row.placePrecision,
      publicState: getPublicState(row, ctx),
      placeName: row.placeName,
      countryCode: toCountryCode(row.placeCountryCode)
    }
  }

  const location = toPublicMapLocation(row, ctx.settings)
  if (!location) return null
  return {
    ...base,
    latitude: location.latitude,
    longitude: location.longitude,
    precision: row.placePrecision,
    placeName: location.name,
    countryCode: location.countryCode
  }
}
