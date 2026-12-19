import { NextRequest } from 'next/server'
import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import { isClockOffsetSeconds } from '@/lib/fitness/photoPlacement'
import {
  type PlacedRidePhoto,
  type RidePhotoPlaces,
  loadRidePhotoPlaces,
  placeRidePhotos,
  saveRidePhotoPlaces,
  suggestClockOffsetSeconds
} from '@/lib/services/fitness-files/ridePhotoPlaces'
import { OAuthGuard } from '@/lib/services/guards/OAuthGuard'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { Scope } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import { getRequestBody } from '@/lib/utils/getRequestBody'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_409,
  ERROR_422,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST
]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

// A JSON body of a few photo ids and one number.
const MAX_BODY_BYTES = 16 * 1024
const MAX_PHOTOS = 100

// No coercion: `''`, `null` or `true` must not read as an offset of 0 or 1.
const ClockOffsetSeconds = z
  .number()
  .refine(isClockOffsetSeconds, 'Not a clock offset')
const ClockOffsetQuery = z
  .string()
  .trim()
  .regex(/^-?\d{1,9}$/)
  .transform(Number)
  .pipe(ClockOffsetSeconds)

const SavePhotoPlacesRequest = z.object({
  clock_offset_seconds: ClockOffsetSeconds,
  // The photos the owner saw in the panel; every unplaced photo when left out.
  media_ids: z.array(z.string().min(1).max(64)).max(MAX_PHOTOS).optional()
})

const toPhotoEntity = ({ candidate, placement }: PlacedRidePhoto) => ({
  id: candidate.mediaId,
  attachment_id: candidate.attachmentId,
  preview_url: candidate.previewUrl,
  taken_at: new Date(candidate.takenAt).toISOString(),
  camera_gear_id: candidate.cameraGearId,
  placement:
    placement.status === 'placed'
      ? {
          status: placement.status,
          latitude: placement.latitude,
          longitude: placement.longitude,
          distance_meters:
            placement.distanceMeters === null
              ? null
              : Math.round(placement.distanceMeters),
          hidden_by_privacy: placement.isHiddenByPrivacy
        }
      : { status: placement.status }
})

type OwnedStatus =
  { error: Response } | { statusId: string; actor: Actor; accountId: string }

// The post's owner only: the photos' times and the ride's whole track,
// privacy zones included, are theirs alone. Anyone else gets the 404 a
// missing post gets, so the answer does not say whether a post they cannot
// read exists.
const resolveOwnedStatus = async (
  req: NextRequest,
  database: Database,
  currentActor: Actor,
  encodedStatusId: string | undefined
): Promise<OwnedStatus> => {
  if (!encodedStatusId) {
    return { error: apiCorsError(req, CORS_HEADERS, 404) }
  }
  const statusId = await resolveStatusIdParam(database, encodedStatusId)
  const status = await database.getStatus({ statusId, withReplies: false })
  if (!status) return { error: apiCorsError(req, CORS_HEADERS, 404) }

  const accountId = currentActor.account?.id
  if (status.actorId !== currentActor.id || !accountId) {
    return { error: apiCorsError(req, CORS_HEADERS, 404) }
  }
  return { statusId: status.id, actor: currentActor, accountId }
}

const toPanelResponse = (places: RidePhotoPlaces, offset: number | null) => {
  const suggested =
    places.rememberedClockOffsetSeconds === null
      ? suggestClockOffsetSeconds(places)
      : null
  const clockOffsetSeconds =
    offset ?? places.rememberedClockOffsetSeconds ?? suggested ?? 0
  return {
    track: places.trackState,
    clock_offset_seconds: clockOffsetSeconds,
    remembered_clock_offset_seconds: places.rememberedClockOffsetSeconds,
    suggested_clock_offset_seconds: suggested,
    photos: placeRidePhotos(places, clockOffsetSeconds).map(toPhotoEntity)
  }
}

/**
 * The owner's "place photos on this ride" panel: the post's photos that have
 * a time and no place, each placed on the ride at `clock_offset_seconds`
 * (default: the camera's remembered offset, else a whole-hour suggestion,
 * else 0). Nothing is written.
 */
export const GET = traceApiRoute(
  'getRidePhotoPlaces',
  OAuthGuard<Params>([Scope.enum.read], async (req, context) => {
    const { database, currentActor, params } = context
    const owned = await resolveOwnedStatus(
      req,
      database,
      currentActor,
      (await params).id
    )
    if ('error' in owned) return owned.error

    const rawOffset = req.nextUrl.searchParams.get('clock_offset_seconds')
    let offset: number | null = null
    if (rawOffset !== null) {
      const parsed = ClockOffsetQuery.safeParse(rawOffset)
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }
      offset = parsed.data
    }

    const places = await loadRidePhotoPlaces(database, {
      statusId: owned.statusId,
      actorId: owned.actor.id,
      accountId: owned.accountId
    })
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: toPanelResponse(places, offset)
    })
  }),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { statusId: params?.id || 'unknown' }
    }
  }
)

/**
 * Save places: writes the place of every photo that lands on the ride and
 * remembers the offset on each camera. Answers 409 while the ride cannot
 * place photos (no finished ride, route data not cached yet, no times).
 */
export const POST = traceApiRoute(
  'saveRidePhotoPlaces',
  OAuthGuard<Params>([Scope.enum.write], async (req, context) => {
    const { database, currentActor, params } = context
    const owned = await resolveOwnedStatus(
      req,
      database,
      currentActor,
      (await params).id
    )
    if ('error' in owned) return owned.error

    let body: unknown
    try {
      body = await getRequestBody(req, { maxBytes: MAX_BODY_BYTES })
    } catch {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }
    const parsed = SavePhotoPlacesRequest.safeParse(body)
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    const places = await loadRidePhotoPlaces(database, {
      statusId: owned.statusId,
      actorId: owned.actor.id,
      accountId: owned.accountId
    })
    if (places.trackState !== 'ready') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { ...ERROR_409, track: places.trackState },
        responseStatusCode: 409
      })
    }

    const result = await saveRidePhotoPlaces(database, {
      places,
      clockOffsetSeconds: parsed.data.clock_offset_seconds,
      actorId: owned.actor.id,
      accountId: owned.accountId,
      mediaIds: parsed.data.media_ids
    })
    logger.info({
      message: 'Placed photos on a ride',
      statusId: owned.statusId,
      actorId: owned.actor.id,
      placed: result.placed.length,
      skipped: result.skipped.length
    })
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        clock_offset_seconds: parsed.data.clock_offset_seconds,
        placed: result.placed.map(toPhotoEntity),
        skipped: result.skipped.map(toPhotoEntity)
      }
    })
  }),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { statusId: params?.id || 'unknown' }
    }
  }
)
