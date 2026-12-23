import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { normalizeRegionParam } from '@/lib/fitness/regions'
import { refuseReadOnlyWrite } from '@/lib/services/billing/readOnlyWrites'
import { isFullMapHeatmap } from '@/lib/services/fitness-files/heatmapTiles/tileSource'
import {
  NulFreeString,
  TrimmedOptionalActivityTypeParam
} from '@/lib/services/fitness-files/queryParams'
import { hasSameOriginProof } from '@/lib/services/guards/sameOriginProof'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { AppRouterParams } from '@/lib/services/guards/types'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { refineHeatmapPeriodKey } from '@/lib/utils/fitnessHeatmapPeriod'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  ERROR_401,
  ERROR_403,
  ERROR_404,
  ERROR_409,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.POST,
  HttpMethod.enum.DELETE
]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

const FitnessRouteHeatmapShareBody = z
  .object({
    activity_type: TrimmedOptionalActivityTypeParam,
    period_type: z.enum(['all_time', 'yearly', 'monthly']),
    period_key: NulFreeString,
    // See the sibling fitness-route-heatmap route: a looser raw cap that
    // normalizeRegionParam rounds + caps under the 255-char cache-key column.
    region: z.string().max(1024).optional()
  })
  .superRefine(refineHeatmapPeriodKey)

// 16 random bytes → 22-char URL-safe token. Unguessable so the capability is the
// token itself, and revocable by clearing it.
const generateShareToken = () => crypto.randomBytes(16).toString('base64url')

export const POST = traceApiRoute(
  'shareFitnessRouteHeatmap',
  async (req: NextRequest, params: AppRouterParams<Params>) => {
    const database = getDatabase()
    if (!database) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }

    const resolved = await resolveSessionActor(database)
    if (resolved.type === 'unauthenticated') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_401,
        responseStatusCode: 401
      })
    }
    if (resolved.type === 'blocked') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    // Manually authenticated cookie-session mutation: apply the same CSRF
    // same-origin proof as AuthenticatedGuard.
    if (!hasSameOriginProof(req)) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    const currentActor = resolved.actor
    const refused = await refuseReadOnlyWrite(req, database, currentActor)
    if (refused) return refused

    const { id: encodedAccountId } = await params.params
    if (!encodedAccountId) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }
    const id = await resolveActorIdParam(database, encodedAccountId)

    if (currentActor.id !== id) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const parsed = FitnessRouteHeatmapShareBody.safeParse(body)
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const {
      activity_type: activityType,
      period_type: periodType,
      period_key: periodKey,
      region: rawRegion
    } = parsed.data

    const existing = await database.getFitnessRouteHeatmapByKey({
      actorId: id,
      activityType: activityType ?? null,
      periodType,
      periodKey,
      region: normalizeRegionParam(rawRegion)
    })

    if (!existing) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    // Only the all-activities, all-time row can be shared: it is the one scope
    // the heatmap page can address, so a token on any other row is a public link
    // its owner could never find again to revoke. The public routes would not
    // resolve it either (see `onlyAllActivitiesAllTimeShares`).
    if (!isFullMapHeatmap(existing)) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    // Only a completed heatmap is shareable — a pending/generating/failed run has
    // no finished routes to publish (and must not expose a partial/failed state
    // on the public embed).
    if (existing.status !== 'completed') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_409,
        responseStatusCode: 409
      })
    }

    // Idempotent: a heatmap that is already shared keeps its existing token so
    // previously-copied embed links stay valid.
    if (existing.shareToken) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { shareToken: existing.shareToken }
      })
    }

    const shareToken = generateShareToken()
    // The set is conditional on `shareToken IS NULL`, so under a concurrent
    // request only one writer wins. Re-read the row and return whatever token is
    // actually stored, so a losing racer still returns a valid (the winner's)
    // token rather than the one it generated but never persisted.
    await database.setFitnessRouteHeatmapShareToken({
      actorId: id,
      id: existing.id,
      shareToken
    })
    const stored = await database.getFitnessRouteHeatmap({ id: existing.id })

    if (!stored?.shareToken) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { shareToken: stored.shareToken }
    })
  },
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)

export const DELETE = traceApiRoute(
  'unshareFitnessRouteHeatmap',
  async (req: NextRequest, params: AppRouterParams<Params>) => {
    const database = getDatabase()
    if (!database) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_500,
        responseStatusCode: 500
      })
    }

    const resolved = await resolveSessionActor(database)
    if (resolved.type === 'unauthenticated') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_401,
        responseStatusCode: 401
      })
    }
    if (resolved.type === 'blocked') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    if (!hasSameOriginProof(req)) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    const currentActor = resolved.actor

    const { id: encodedAccountId } = await params.params
    if (!encodedAccountId) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }
    const id = await resolveActorIdParam(database, encodedAccountId)

    if (currentActor.id !== id) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_403,
        responseStatusCode: 403
      })
    }

    const url = new URL(req.url)
    const parsed = FitnessRouteHeatmapShareBody.safeParse(
      Object.fromEntries(url.searchParams.entries())
    )
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const {
      activity_type: activityType,
      period_type: periodType,
      period_key: periodKey,
      region: rawRegion
    } = parsed.data

    const existing = await database.getFitnessRouteHeatmapByKey({
      actorId: id,
      activityType: activityType ?? null,
      periodType,
      periodKey,
      region: normalizeRegionParam(rawRegion)
    })

    if (existing) {
      await database.clearFitnessRouteHeatmapShareToken({
        actorId: id,
        id: existing.id
      })
    }

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { shared: false }
    })
  },
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
