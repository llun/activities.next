import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { IMPORT_STRAVA_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { resolveStravaDefaultVisibility } from '@/lib/services/strava/defaultVisibility'
import {
  SMALL_REQUEST_BODY_MAX_BYTES,
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { apiResponse } from '@/lib/utils/response'
import { timingSafeStringEqual } from '@/lib/utils/timingSafeStringEqual'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

type Params = { webhookToken: string }

// The webhook token is the endpoint's only credential, so it never reaches a
// log line. A short hash keeps two events distinguishable without being
// reversible.
const getWebhookTokenFingerprint = (webhookToken: string) =>
  getHashFromString(webhookToken).slice(0, 12)

const StravaWebhookEventSchema = z
  .object({
    object_type: z.string(),
    object_id: z.union([z.string(), z.number()]),
    aspect_type: z.string(),
    owner_id: z.number().optional(),
    event_time: z.number().optional()
  })
  .superRefine((event, ctx) => {
    // Strava sends every athlete's events to the app's one subscription, so an
    // activity create event without an owner cannot be attributed to a
    // connection. Requiring it here means the import job never sees one it
    // cannot check, instead of skipping the check for a missing id.
    if (
      event.object_type === 'activity' &&
      event.aspect_type === 'create' &&
      event.owner_id === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['owner_id'],
        message: 'owner_id is required for activity create events'
      })
    }
  })

export const GET = traceApiRoute(
  'stravaWebhookVerification',
  async (req: NextRequest, context: { params: Promise<Params> }) => {
    const { webhookToken } = await context.params
    const { searchParams } = new URL(req.url)

    const mode = searchParams.get('hub.mode')
    const token = searchParams.get('hub.verify_token')
    const challenge = searchParams.get('hub.challenge')

    if (mode === 'subscribe' && challenge) {
      const database = await getDatabase()
      if (!database) {
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Database unavailable' },
          responseStatusCode: 500
        })
      }

      const fitnessSettings = await database.getFitnessSettingsByWebhookToken({
        webhookToken,
        serviceType: 'strava'
      })

      if (!fitnessSettings) {
        logger.warn({
          message: 'No fitness settings found for webhook token'
        })
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Webhook not configured' },
          responseStatusCode: 404
        })
      }

      if (!timingSafeStringEqual(token, fitnessSettings.webhookToken)) {
        logger.warn({
          message: 'Strava webhook verification token mismatch',
          actorId: fitnessSettings.actorId
        })
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Invalid verify token' },
          responseStatusCode: 403
        })
      }

      logger.info({
        message: 'Strava webhook verification successful',
        actorId: fitnessSettings.actorId
      })

      return apiResponse({
        req,
        allowedMethods: [],
        data: { 'hub.challenge': challenge },
        responseStatusCode: 200
      })
    }

    return apiResponse({
      req,
      allowedMethods: [],
      data: { error: 'Invalid verification request' },
      responseStatusCode: 400
    })
  }
)

export const POST = traceApiRoute(
  'stravaWebhookEvent',
  async (req: NextRequest, context: { params: Promise<Params> }) => {
    const { webhookToken } = await context.params

    // Unauthenticated: bound the body before it is buffered and parsed.
    let bodyRaw: unknown
    try {
      bodyRaw = JSON.parse(
        await readRequestTextWithLimit(req, SMALL_REQUEST_BODY_MAX_BYTES)
      )
    } catch (error) {
      const isTooLarge = isRequestBodyTooLargeError(error)
      return apiResponse({
        req,
        allowedMethods: [],
        data: {
          error: isTooLarge ? 'Payload Too Large' : 'Invalid webhook payload'
        },
        responseStatusCode: isTooLarge ? 413 : 400
      })
    }

    try {
      const parsedBody = StravaWebhookEventSchema.safeParse(bodyRaw)

      if (!parsedBody.success) {
        logger.warn({
          message: 'Invalid Strava webhook payload',
          webhookTokenFingerprint: getWebhookTokenFingerprint(webhookToken),
          error: parsedBody.error.issues
        })
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Invalid webhook payload' },
          responseStatusCode: 400
        })
      }

      const body = parsedBody.data

      logger.info({
        message: 'Strava webhook event received',
        eventType: body.object_type,
        aspectType: body.aspect_type
      })

      const database = await getDatabase()
      if (!database) {
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Database unavailable' },
          responseStatusCode: 500
        })
      }

      const fitnessSettings = await database.getFitnessSettingsByWebhookToken({
        webhookToken,
        serviceType: 'strava'
      })

      if (!fitnessSettings?.accessToken) {
        logger.warn({
          message: 'No Strava connection found for webhook token'
        })
        return apiResponse({
          req,
          allowedMethods: [],
          data: { error: 'Invalid webhook' },
          responseStatusCode: 404
        })
      }

      if (body.object_type !== 'activity' || body.aspect_type !== 'create') {
        return apiResponse({
          req,
          allowedMethods: [],
          data: { success: true, ignored: true },
          responseStatusCode: 200
        })
      }

      const stravaActivityId = String(body.object_id)
      const visibility = resolveStravaDefaultVisibility({
        storedVisibility: fitnessSettings.defaultVisibility,
        actorId: fitnessSettings.actorId
      })

      await getQueue().publish({
        id: getHashFromString(
          `${fitnessSettings.actorId}:strava-activity:${stravaActivityId}:import`
        ),
        name: IMPORT_STRAVA_ACTIVITY_JOB_NAME,
        data: {
          actorId: fitnessSettings.actorId,
          stravaActivityId,
          // Strava sends every athlete's events to the app's single
          // subscription, so the event's owner is checked against the
          // connection's athlete before anything is imported.
          ownerId: body.owner_id,
          visibility,
          // The one entry point that emails: a single activity arriving
          // unattended, which is the whole reason to tell the user. Retry-all
          // and the scripts/fitness recovery tools drive the same job in bulk
          // and deliberately leave this off.
          notifyOnComplete: true,
          // Same entry point, same reason: this is a ride the user just
          // finished and expects their followers to see. The bulk recovery
          // paths leave it off so a sweep never re-delivers a timeline's worth
          // of activities.
          publishSendNote: true,
          // Same entry point again: the post is the news that the ride
          // happened, so it is stamped when the import publishes it rather than
          // backdated to the moment the ride began — a long ride would
          // otherwise arrive already buried under everything posted while it
          // was still being ridden. The recorded start time is unaffected; it
          // lives on the fitness file and is what the activity page and every
          // fitness rollup read.
          postAtImportTime: true
        }
      })

      logger.info({
        message: 'Queued Strava activity import from webhook',
        actorId: fitnessSettings.actorId,
        stravaActivityId,
        eventType: body.aspect_type
      })

      return apiResponse({
        req,
        allowedMethods: [],
        data: { success: true },
        responseStatusCode: 200
      })
    } catch (error) {
      logger.error({
        message: 'Strava webhook processing error',
        err: toLoggableError(error)
      })
      return apiResponse({
        req,
        allowedMethods: [],
        data: { error: 'Processing failed' },
        responseStatusCode: 500
      })
    }
  }
)
