import { z } from 'zod'

import {
  FUNCTIONAL_THRESHOLD_POWER_RANGE,
  MAX_HEART_RATE_RANGE,
  RESTING_HEART_RATE_RANGE
} from '@/lib/fitness/trainingZones'
import {
  FITNESS_PRIVACY_RADIUS_OPTIONS,
  getFitnessPrivacyLocations,
  sanitizePrivacyLocationSettings,
  sanitizePrivacyRadiusMeters
} from '@/lib/services/fitness-files/privacy'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const PrivacyRadiusSchema = z
  .number()
  .refine(
    (value) =>
      FITNESS_PRIVACY_RADIUS_OPTIONS.includes(
        value as (typeof FITNESS_PRIVACY_RADIUS_OPTIONS)[number]
      ),
    {
      message: `Privacy radius must be one of ${FITNESS_PRIVACY_RADIUS_OPTIONS.join(', ')}`
    }
  )

const PrivacyLocationRadiusSchema = z
  .number()
  .refine(
    (value) =>
      value > 0 &&
      FITNESS_PRIVACY_RADIUS_OPTIONS.includes(
        value as (typeof FITNESS_PRIVACY_RADIUS_OPTIONS)[number]
      ),
    {
      message: `Privacy location radius must be one of ${FITNESS_PRIVACY_RADIUS_OPTIONS.filter((radius) => radius > 0).join(', ')}`
    }
  )

const zoneInput = (
  name: string,
  unit: string,
  range: { min: number; max: number }
) =>
  z
    .number()
    .int(`${name} must be a whole number`)
    .min(range.min, `${name} must be ${range.min}–${range.max} ${unit}`)
    .max(range.max, `${name} must be ${range.min}–${range.max} ${unit}`)
    .nullable()

// All three are sent together, as the zones form saves them; null clears one.
const FitnessGeneralSettingsZonesRequest = z
  .object({
    maxHeartRate: zoneInput('Max heart rate', 'bpm', MAX_HEART_RATE_RANGE),
    restingHeartRate: zoneInput(
      'Resting heart rate',
      'bpm',
      RESTING_HEART_RATE_RANGE
    ),
    functionalThresholdPower: zoneInput(
      'Functional threshold power',
      'W',
      FUNCTIONAL_THRESHOLD_POWER_RANGE
    )
  })
  .strict()
  .refine(
    ({ maxHeartRate, restingHeartRate }) =>
      maxHeartRate === null ||
      restingHeartRate === null ||
      restingHeartRate < maxHeartRate,
    {
      message: 'Resting heart rate must be below max heart rate',
      path: ['restingHeartRate']
    }
  )

const ZONE_FIELDS = [
  'maxHeartRate',
  'restingHeartRate',
  'functionalThresholdPower'
] as const

// The post switches on the privacy page: the AI route description and the
// averages in ride captions. Each saves on its own, so either may come alone.
const FitnessGeneralSettingsPostOptionsRequest = z
  .object({
    generateRouteDescription: z.boolean().optional(),
    captionAverages: z.boolean().optional()
  })
  .strict()
  .refine(
    (value) =>
      value.generateRouteDescription !== undefined ||
      value.captionAverages !== undefined
  )

const FitnessGeneralSettingsLegacyRequest = z.object({
  privacyHomeLatitude: z.number().min(-90).max(90).nullable(),
  privacyHomeLongitude: z.number().min(-180).max(180).nullable(),
  privacyHideRadiusMeters: PrivacyRadiusSchema,
  generateRouteDescription: z.boolean().optional(),
  captionAverages: z.boolean().optional()
})

const FitnessGeneralSettingsListRequest = z.object({
  privacyLocations: z
    .array(
      z.object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        hideRadiusMeters: PrivacyLocationRadiusSchema
      })
    )
    .max(25),
  generateRouteDescription: z.boolean().optional(),
  captionAverages: z.boolean().optional()
})

type FitnessGeneralSettingsRequest =
  | z.infer<typeof FitnessGeneralSettingsZonesRequest>
  | z.infer<typeof FitnessGeneralSettingsLegacyRequest>
  | z.infer<typeof FitnessGeneralSettingsListRequest>
  | z.infer<typeof FitnessGeneralSettingsPostOptionsRequest>

const hasZonesPayload = (body: unknown) =>
  body !== null &&
  typeof body === 'object' &&
  ZONE_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(body, field))

const hasPrivacyLocationsPayload = (body: unknown) =>
  body !== null &&
  typeof body === 'object' &&
  Object.prototype.hasOwnProperty.call(body, 'privacyLocations')

const hasLegacyPrivacyPayload = (body: unknown) =>
  body !== null &&
  typeof body === 'object' &&
  (Object.prototype.hasOwnProperty.call(body, 'privacyHomeLatitude') ||
    Object.prototype.hasOwnProperty.call(body, 'privacyHomeLongitude') ||
    Object.prototype.hasOwnProperty.call(body, 'privacyHideRadiusMeters'))

const safeParseFitnessGeneralSettingsRequest = (
  body: unknown
):
  | { success: true; data: FitnessGeneralSettingsRequest }
  | { success: false; error?: string } => {
  if (hasZonesPayload(body)) {
    const zonesResult = FitnessGeneralSettingsZonesRequest.safeParse(body)
    return zonesResult.success
      ? { success: true, data: zonesResult.data }
      : { success: false, error: zonesResult.error.issues[0]?.message }
  }

  const listResult = FitnessGeneralSettingsListRequest.safeParse(body)
  if (listResult.success) return { success: true, data: listResult.data }
  if (hasPrivacyLocationsPayload(body)) return { success: false }

  const legacyResult = FitnessGeneralSettingsLegacyRequest.safeParse(body)
  if (legacyResult.success) return { success: true, data: legacyResult.data }
  if (hasLegacyPrivacyPayload(body)) return { success: false }

  const postOptionsResult =
    FitnessGeneralSettingsPostOptionsRequest.safeParse(body)
  return postOptionsResult.success
    ? { success: true, data: postOptionsResult.data }
    : { success: false }
}

interface FitnessGeneralSettingsResponse {
  success?: boolean
  error?: string
  privacyLocations: Array<{
    latitude: number
    longitude: number
    hideRadiusMeters: number
  }>
  privacyHomeLatitude: number | null
  privacyHomeLongitude: number | null
  privacyHideRadiusMeters: number
  generateRouteDescription: boolean
  captionAverages: boolean
  maxHeartRate: number | null
  restingHeartRate: number | null
  functionalThresholdPower: number | null
}

const toPrivacyLocationsResponse = (
  settings:
    | {
        privacyLocations?: unknown
        privacyHomeLatitude?: number | null
        privacyHomeLongitude?: number | null
        privacyHideRadiusMeters?: number | null
        generateRouteDescription?: boolean | null
        captionAverages?: boolean | null
        maxHeartRate?: number | null
        restingHeartRate?: number | null
        functionalThresholdPower?: number | null
      }
    | null
    | undefined
): FitnessGeneralSettingsResponse => {
  const runtimeLocations = getFitnessPrivacyLocations(settings)
  const privacyLocations = runtimeLocations.map((location) => ({
    latitude: location.lat,
    longitude: location.lng,
    hideRadiusMeters: location.radiusMeters
  }))
  const firstLocation = privacyLocations[0]

  return {
    privacyLocations,
    privacyHomeLatitude: firstLocation?.latitude ?? null,
    privacyHomeLongitude: firstLocation?.longitude ?? null,
    privacyHideRadiusMeters: sanitizePrivacyRadiusMeters(
      firstLocation?.hideRadiusMeters
    ),
    generateRouteDescription: settings?.generateRouteDescription ?? false,
    captionAverages: settings?.captionAverages ?? false,
    maxHeartRate: settings?.maxHeartRate ?? null,
    restingHeartRate: settings?.restingHeartRate ?? null,
    functionalThresholdPower: settings?.functionalThresholdPower ?? null
  }
}

type NormalizedSettingsPayload =
  | {
      error: string
    }
  | {
      privacyLocations?: Array<{
        latitude: number
        longitude: number
        hideRadiusMeters: number
      }>
      privacyHomeLatitude?: number | null
      privacyHomeLongitude?: number | null
      privacyHideRadiusMeters?: number
      generateRouteDescription?: boolean
      captionAverages?: boolean
      zones?: z.infer<typeof FitnessGeneralSettingsZonesRequest>
    }

// The post switches may ride along with any privacy save, so every shape
// carries them through rather than dropping one it did not expect.
const toPostOptions = (parsed: {
  generateRouteDescription?: boolean
  captionAverages?: boolean
}) => ({
  ...(parsed.generateRouteDescription !== undefined
    ? { generateRouteDescription: parsed.generateRouteDescription }
    : {}),
  ...(parsed.captionAverages !== undefined
    ? { captionAverages: parsed.captionAverages }
    : {})
})

const toSettingsPayload = (
  parsed: FitnessGeneralSettingsRequest
): NormalizedSettingsPayload => {
  if ('maxHeartRate' in parsed) {
    return { zones: parsed }
  }

  if ('privacyLocations' in parsed) {
    const privacyLocations = sanitizePrivacyLocationSettings(
      parsed.privacyLocations
    )
    const firstLocation = privacyLocations[0]

    return {
      privacyLocations,
      privacyHomeLatitude: firstLocation?.latitude ?? null,
      privacyHomeLongitude: firstLocation?.longitude ?? null,
      privacyHideRadiusMeters: sanitizePrivacyRadiusMeters(
        firstLocation?.hideRadiusMeters
      ),
      ...toPostOptions(parsed)
    }
  }

  if ('privacyHomeLatitude' in parsed) {
    const hasLatitude = parsed.privacyHomeLatitude !== null
    const hasLongitude = parsed.privacyHomeLongitude !== null

    if (hasLatitude !== hasLongitude) {
      return {
        error: 'Latitude and longitude must be provided together'
      }
    }

    if (parsed.privacyHideRadiusMeters > 0 && !(hasLatitude && hasLongitude)) {
      return {
        error:
          'A home location is required when privacy radius is greater than 0'
      }
    }

    const privacyLocations =
      hasLatitude &&
      hasLongitude &&
      parsed.privacyHomeLatitude !== null &&
      parsed.privacyHomeLongitude !== null &&
      parsed.privacyHideRadiusMeters > 0
        ? [
            {
              latitude: parsed.privacyHomeLatitude,
              longitude: parsed.privacyHomeLongitude,
              hideRadiusMeters: parsed.privacyHideRadiusMeters
            }
          ]
        : []

    return {
      privacyLocations,
      privacyHomeLatitude: parsed.privacyHomeLatitude,
      privacyHomeLongitude: parsed.privacyHomeLongitude,
      privacyHideRadiusMeters: parsed.privacyHideRadiusMeters,
      ...toPostOptions(parsed)
    }
  }

  return toPostOptions(parsed)
}

export const GET = traceApiRoute(
  'getFitnessGeneralSettings',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    const settings = await database.getFitnessSettings({
      actorId: currentActor.id,
      serviceType: 'general'
    })

    return apiResponse({
      req,
      allowedMethods: [],
      data: toPrivacyLocationsResponse(settings),
      responseStatusCode: 200
    })
  })
)

export const POST = traceApiRoute(
  'saveFitnessGeneralSettings',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    let body: unknown
    try {
      body = await req.json()
    } catch (_error) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const parsed = safeParseFitnessGeneralSettingsRequest(body)
    if (!parsed.success) {
      return parsed.error
        ? apiResponse({
            req,
            allowedMethods: [],
            data: { error: parsed.error },
            responseStatusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY
          })
        : apiErrorResponse(HTTP_STATUS.UNPROCESSABLE_ENTITY)
    }

    const normalized = toSettingsPayload(parsed.data)
    if ('error' in normalized) {
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: normalized.error },
        responseStatusCode: 400
      })
    }

    try {
      const existing = await database.getFitnessSettings({
        actorId: currentActor.id,
        serviceType: 'general'
      })

      // Every change of the zones is dated, so the training chart scores a
      // past activity with the FTP and heart rates that applied then. A zones
      // save records its values before writing them: if that fails the save
      // fails and nothing changed, so a retry is complete; if the settings
      // write fails instead, the next save puts the entry right (below).
      const thresholdsBefore = {
        functionalThresholdPower: existing?.functionalThresholdPower ?? null,
        maxHeartRate: existing?.maxHeartRate ?? null,
        restingHeartRate: existing?.restingHeartRate ?? null
      }
      if (normalized.zones) {
        await database.recordFitnessThresholds({
          actorId: currentActor.id,
          effectiveFrom: Date.now(),
          functionalThresholdPower:
            normalized.zones.functionalThresholdPower ?? null,
          maxHeartRate: normalized.zones.maxHeartRate ?? null,
          restingHeartRate: normalized.zones.restingHeartRate ?? null,
          previous: existing ? thresholdsBefore : null
        })
      }

      const saved = existing
        ? await database.updateFitnessSettings({
            id: existing.id,
            ...(normalized.privacyLocations !== undefined
              ? {
                  privacyLocations: normalized.privacyLocations,
                  privacyHomeLatitude: normalized.privacyHomeLatitude,
                  privacyHomeLongitude: normalized.privacyHomeLongitude,
                  privacyHideRadiusMeters: normalized.privacyHideRadiusMeters
                }
              : {}),
            ...(normalized.generateRouteDescription !== undefined
              ? {
                  generateRouteDescription: normalized.generateRouteDescription
                }
              : {}),
            ...(normalized.captionAverages !== undefined
              ? { captionAverages: normalized.captionAverages }
              : {}),
            ...normalized.zones
          })
        : await database.createFitnessSettings({
            actorId: currentActor.id,
            serviceType: 'general',
            privacyLocations: normalized.privacyLocations ?? [],
            privacyHomeLatitude: normalized.privacyHomeLatitude ?? undefined,
            privacyHomeLongitude: normalized.privacyHomeLongitude ?? undefined,
            privacyHideRadiusMeters: normalized.privacyHideRadiusMeters ?? 0,
            generateRouteDescription:
              normalized.generateRouteDescription ?? false,
            captionAverages: normalized.captionAverages ?? false,
            ...normalized.zones
          })

      if (!saved) {
        return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
      }

      // Any other save leaves the zones as they are, and only puts the history
      // right, from now on, when it no longer matches them (a zones save whose
      // settings write failed). It dates the zones it reads back after its own
      // write, not the ones read before it. A zones save caught between its two
      // writes can still be dated over until the next save; the two writes
      // are not one transaction. A failure here is logged, not the save's: the
      // next save tries again.
      if (!normalized.zones) {
        try {
          await database.recordFitnessThresholds({
            actorId: currentActor.id,
            effectiveFrom: Date.now(),
            functionalThresholdPower: saved.functionalThresholdPower ?? null,
            maxHeartRate: saved.maxHeartRate ?? null,
            restingHeartRate: saved.restingHeartRate ?? null,
            previous: existing ? thresholdsBefore : null
          })
        } catch (error) {
          logger.error({
            message: 'Failed to put the fitness threshold history right',
            actorId: currentActor.id,
            err: toLoggableError(error)
          })
        }
      }

      return apiResponse({
        req,
        allowedMethods: [],
        data: {
          success: true,
          ...toPrivacyLocationsResponse(saved)
        },
        responseStatusCode: 200
      })
    } catch (error) {
      logger.error({
        message: 'Failed to save fitness general settings',
        actorId: currentActor.id,
        err: toLoggableError(error)
      })
      return apiErrorResponse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  })
)
