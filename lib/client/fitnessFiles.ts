import {
  ApiRequestError,
  parseApiError,
  throwApiError
} from '@/lib/client/http'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'
import { toIdPathSegment } from '@/lib/utils/urlToId'

import type { FitnessImportBatchResult } from './fitnessImports'

export interface FitnessProcessingState {
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  processingStuck: boolean
  hasMapData: boolean
}

export interface StatusFitnessFileItem {
  id: string
  actorId: string
  fileName: string
  fileType: 'fit' | 'gpx' | 'tcx' | 'zip'
  statusId: string | null
  isPrimary: boolean
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  totalDistanceMeters: number | null
  totalDurationSeconds: number | null
  movingTimeSeconds: number | null
  elevationGainMeters: number | null
  activityType: string | null
  activityStartTime: number | null
  hasMapData: boolean
  description: string | null
  deviceManufacturer: string | null
  deviceName: string | null
  sourceUrl: string | null
  gearId: string | null
  gearName: string | null
  deviceGearId: string | null
  deviceGearName: string | null
  avgPower?: number | null
  maxPower?: number | null
  avgHeartRate?: number | null
  maxHeartRate?: number | null
  totalWorkKj?: number | null
  elevationSeries?: number[] | null
}

export const getFitnessImportBatch = async (
  batchId: string
): Promise<FitnessImportBatchResult> => {
  const response = await fetch(
    `/api/v1/fitness/import/${encodeURIComponent(batchId)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    }
  )

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to fetch fitness import batch.'
    )
    throw new ApiRequestError(errorDetails, response.status)
  }

  return response.json()
}

export const retryFitnessImportBatch = async (
  batchId: string,
  visibility: MastodonVisibility,
  { matchExistingPosts = false }: { matchExistingPosts?: boolean } = {}
): Promise<{ batchId: string; retried: number }> => {
  const response = await fetch(
    `/api/v1/fitness/import/${encodeURIComponent(batchId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        visibility,
        ...(matchExistingPosts ? { matchExistingPosts: true } : {})
      })
    }
  )

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to retry fitness import.'
    )
    throw new Error(errorDetails)
  }

  return response.json()
}

/**
 * Returns the processing state of a status's primary fitness file so a
 * processing post can poll for progress and resolve to its finished state
 * without a manual reload. Returns null when the status has no fitness file
 * (e.g. it was deleted) so callers can stop polling.
 */
export const getFitnessProcessingState = async (
  statusId: string
): Promise<FitnessProcessingState | null> => {
  const response = await fetch(
    `/api/v1/fitness-files/by-status?statusId=${encodeURIComponent(statusId)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    }
  )

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to fetch fitness processing state.'
    )
    throw new ApiRequestError(errorDetails, response.status)
  }

  const data = (await response.json()) as {
    files?: Array<{
      isPrimary?: boolean
      processingStatus?: FitnessProcessingState['processingStatus']
      processingStuck?: boolean
      hasMapData?: boolean
    }>
  }

  const files = data.files ?? []
  if (files.length === 0) {
    return null
  }

  // The post surfaces its primary file; fall back to the first file when no
  // file is flagged primary (older rows default to primary anyway).
  const primary = files.find((file) => file.isPrimary) ?? files[0]

  return {
    processingStatus: primary.processingStatus ?? 'pending',
    processingStuck: Boolean(primary.processingStuck),
    hasMapData: Boolean(primary.hasMapData)
  }
}

/**
 * Lists every fitness file attached to a status (an activity can aggregate
 * several uploaded files). Returns null when the endpoint is unavailable so the
 * caller can fall back to the file metadata embedded in the status payload.
 */
export const getFitnessFilesByStatus = async (
  statusId: string
): Promise<StatusFitnessFileItem[] | null> => {
  const response = await fetch(
    `/api/v1/fitness-files/by-status?statusId=${encodeURIComponent(statusId)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    }
  )

  if (!response.ok) return null

  const data = (await response.json()) as {
    files?: StatusFitnessFileItem[]
  } | null
  return data && Array.isArray(data.files) ? data.files : null
}

export interface MakeFitnessFilePrimaryResult {
  file: StatusFitnessFileItem
  /** The map was already redrawn, so a re-read of the page shows it. */
  processed: boolean
  /** Nothing changed: the recording already was the primary. */
  alreadyPrimary: boolean
}

/**
 * Makes one of an activity's recordings its primary one, the file the post, its
 * route map and the totals follow. Resolves to that file as the activity page
 * holds it (gear names resolved), so the caller can update its own list, and to
 * whether the server has already redrawn the map (`processed`): only then does
 * a re-read of the page show the new map.
 *
 * The error text is chosen here for the statuses that have nothing better to
 * say. A 409 (another import holds the activity) and a 422 (which of the two
 * not-ready cases) carry a specific sentence in the response, which is used as
 * it is; the fixed text is the fallback when the body cannot be read.
 */
export const makeFitnessFilePrimary = async (
  fitnessFileId: string
): Promise<MakeFitnessFilePrimaryResult> => {
  const response = await fetch(
    `/api/v1/fitness-files/${encodeURIComponent(fitnessFileId)}/primary`,
    {
      method: 'POST',
      headers: { Accept: 'application/json' }
    }
  )

  if (!response.ok) {
    if (response.status === 404) {
      throw new ApiRequestError('This recording could not be found.', 404)
    }
    if (response.status === 409) {
      throw new ApiRequestError(
        (await readErrorMessage(response)) ??
          'Another import is updating this activity. Try again in a moment.',
        409
      )
    }
    if (response.status === 422) {
      throw new ApiRequestError(
        (await readErrorMessage(response)) ??
          'This recording cannot be made primary until its processing has finished.',
        422
      )
    }
    throw new ApiRequestError(
      'Failed to make this the primary recording.',
      response.status
    )
  }

  const { processed, alreadyPrimary, ...file } =
    (await response.json()) as Partial<StatusFitnessFileItem> & {
      processed?: boolean
      alreadyPrimary?: boolean
    }
  return {
    // Everything but `id` can be missing: after a swap the server falls back
    // to the bare id and flag when it cannot read the file back, and the page
    // merges whatever arrives into the file it already holds.
    file: { ...file, id: fitnessFileId } as StatusFitnessFileItem,
    processed: processed === true,
    alreadyPrimary: alreadyPrimary === true
  }
}

/**
 * Adds a recording to one of the owner's activity posts. Resolves with the new
 * recording as the by-status list shows it; rejects with an `ApiRequestError`
 * whose message is the server's reason, and whose `details` carry its
 * `error_description` (see `getApiErrorDescription`).
 */
export const addFitnessRecording = async (
  statusId: string,
  file: File
): Promise<StatusFitnessFileItem> => {
  const formData = new FormData()
  formData.append('statusId', statusId)
  formData.append('file', file)

  const response = await fetch('/api/v1/fitness-files/recordings', {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData
  })

  if (response.status === 404) {
    throw new ApiRequestError('This activity could not be found.', 404)
  }
  if (!response.ok) {
    await throwApiError(response, "Couldn't add the recording")
  }

  return (await response.json()) as StatusFitnessFileItem
}

/** The Mastodon `error_description` an `ApiRequestError` body carried, if any. */
export const getApiErrorDescription = (error: unknown): string | null => {
  const description =
    error instanceof ApiRequestError
      ? error.details?.error_description
      : undefined
  return typeof description === 'string' && description ? description : null
}

const readErrorMessage = async (response: Response): Promise<string | null> => {
  try {
    const body = (await response.json()) as { error?: unknown }
    return typeof body.error === 'string' && body.error.length > 0
      ? body.error
      : null
  } catch {
    return null
  }
}

/**
 * Fetches a short-lived Apple MapKit JS authorization token. Returns `null` when
 * the instance is not configured for the Apple map provider, or on any failure,
 * so the caller can fall back to another provider. The token is deliberately not
 * cached: MapKit re-invokes its `authorizationCallback` when the token expires.
 */
export const getAppleMapsToken = async (): Promise<string | null> => {
  try {
    const response = await fetch('/api/v1/fitness/apple-maps-token', {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    })
    if (!response.ok) return null

    const data = (await response.json()) as { token?: string } | null
    return typeof data?.token === 'string' ? data.token : null
  } catch {
    return null
  }
}

/**
 * Retries every failed/stuck fitness import for the current actor in one call,
 * so the owner doesn't have to retry each post individually.
 */
export const retryAllFitnessImports = async (): Promise<{
  retried: number
  batches: number
  failedBatches: number
}> => {
  const response = await fetch('/api/v1/fitness/retry-failed', {
    method: 'POST'
  })

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to retry fitness imports.'
    )
    throw new Error(errorDetails)
  }

  return response.json()
}

export const deleteFitnessFile = async (id: string): Promise<void> => {
  const response = await fetch(`/api/v1/accounts/fitness-files/${id}`, {
    method: 'DELETE'
  })

  if (!response.ok) {
    const errorDetails = await parseApiError(
      response,
      'Failed to delete fitness file.'
    )
    throw new Error(errorDetails)
  }
}

/**
 * Deletes a fitness file only if no post uses it. Resolves false when the
 * server kept it because a post does (422), true once it is gone (a 404
 * included: deleted in another tab). Rejects with the server's message.
 */
export const deleteUnpostedFitnessFile = async (
  id: string
): Promise<boolean> => {
  const response = await fetch(
    `/api/v1/accounts/fitness-files/${encodeURIComponent(id)}?if_unposted=true`,
    { method: 'DELETE' }
  )
  if (response.status === 422) return false
  if (response.ok || response.status === 404) return true
  throw new Error(
    await parseApiError(response, 'Failed to delete fitness file.')
  )
}

/** Where one photo lands on the ride at the panel's clock offset. */
export type RidePhotoPlacement =
  | {
      status: 'placed'
      latitude: number
      longitude: number
      /** Along the ride from its start, when the track has distances. */
      distanceMeters: number | null
      /** Inside a fitness privacy zone, so it is saved as hidden. */
      hiddenByPrivacy: boolean
    }
  | { status: 'before' | 'after' | 'unknown' }

export interface RidePhotoPlaceRow {
  mediaId: string
  attachmentId: string
  previewUrl: string
  /** The time the camera wrote (epoch milliseconds), before the offset. */
  takenAt: number
  placement: RidePhotoPlacement
}

export type RidePhotoTrackState =
  'ready' | 'no_ride' | 'not_ready' | 'no_timestamps'

export interface RidePhotoPlacesPanelData {
  track: RidePhotoTrackState
  clockOffsetSeconds: number
  rememberedClockOffsetSeconds: number | null
  suggestedClockOffsetSeconds: number | null
  photos: RidePhotoPlaceRow[]
}

interface RidePhotoEntity {
  id: string
  attachment_id: string
  preview_url: string
  taken_at: string
  placement: {
    status: 'placed' | 'before' | 'after' | 'unknown'
    latitude?: number
    longitude?: number
    distance_meters?: number | null
    hidden_by_privacy?: boolean
  }
}

const toRidePhotoPlaceRow = (entity: RidePhotoEntity): RidePhotoPlaceRow => {
  const { placement } = entity
  return {
    mediaId: entity.id,
    attachmentId: entity.attachment_id,
    previewUrl: entity.preview_url,
    takenAt: Date.parse(entity.taken_at),
    placement:
      placement.status === 'placed'
        ? {
            status: 'placed',
            latitude: placement.latitude as number,
            longitude: placement.longitude as number,
            distanceMeters: placement.distance_meters ?? null,
            hiddenByPrivacy: placement.hidden_by_privacy === true
          }
        : { status: placement.status }
  }
}

/**
 * The owner's "place photos on this ride" panel: the post's photos that have
 * a time and no place, each placed on the ride at `clockOffsetSeconds` (the
 * server's default when left out: the camera's remembered offset, else a
 * suggested whole hour, else 0). Nothing is written.
 */
export const getRidePhotoPlaces = async (
  statusId: string,
  { clockOffsetSeconds }: { clockOffsetSeconds?: number } = {}
): Promise<RidePhotoPlacesPanelData> => {
  const query =
    clockOffsetSeconds === undefined
      ? ''
      : `?clock_offset_seconds=${encodeURIComponent(String(clockOffsetSeconds))}`
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/photo-places${query}`,
    { method: 'GET', headers: { Accept: 'application/json' } }
  )
  if (!response.ok) {
    await throwApiError(response, "Couldn't read the photos to place")
  }
  const data = (await response.json()) as {
    track: RidePhotoTrackState
    clock_offset_seconds: number
    remembered_clock_offset_seconds: number | null
    suggested_clock_offset_seconds: number | null
    photos: RidePhotoEntity[]
  }
  return {
    track: data.track,
    clockOffsetSeconds: data.clock_offset_seconds,
    rememberedClockOffsetSeconds: data.remembered_clock_offset_seconds,
    suggestedClockOffsetSeconds: data.suggested_clock_offset_seconds,
    photos: data.photos.map(toRidePhotoPlaceRow)
  }
}

/**
 * Save places: writes the place of each of `mediaIds` that lands on the ride
 * at `clockOffsetSeconds`, and remembers the offset on the camera. Resolves to
 * the photos placed and the ones left as they were.
 */
export const saveRidePhotoPlaces = async (
  statusId: string,
  {
    clockOffsetSeconds,
    mediaIds
  }: { clockOffsetSeconds: number; mediaIds: string[] }
): Promise<{ placed: RidePhotoPlaceRow[]; skipped: RidePhotoPlaceRow[] }> => {
  const response = await fetch(
    `/api/v1/statuses/${toIdPathSegment(statusId)}/photo-places`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        clock_offset_seconds: clockOffsetSeconds,
        media_ids: mediaIds
      })
    }
  )
  if (!response.ok) {
    await throwApiError(response, "Couldn't save the places")
  }
  const data = (await response.json()) as {
    placed: RidePhotoEntity[]
    skipped: RidePhotoEntity[]
  }
  return {
    placed: data.placed.map(toRidePhotoPlaceRow),
    skipped: data.skipped.map(toRidePhotoPlaceRow)
  }
}
