import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { normalizeRegionParam } from '@/lib/fitness/regions'
import { GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME } from '@/lib/jobs/names'
import { refuseReadOnlyWrite } from '@/lib/services/billing/readOnlyWrites'
import {
  HeatmapTileSource,
  buildHeatmapTileSource
} from '@/lib/services/fitness-files/heatmapTiles/tileSource'
import {
  FULL_MAP_PYRAMID_VARIANT,
  pyramidVariantKey
} from '@/lib/services/fitness-files/heatmapTiles/variant'
import {
  NulFreeString,
  TrimmedOptionalActivityTypeParam
} from '@/lib/services/fitness-files/queryParams'
import { hasSameOriginProof } from '@/lib/services/guards/sameOriginProof'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { AppRouterParams } from '@/lib/services/guards/types'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { getQueue } from '@/lib/services/queue'
import {
  FitnessRouteHeatmap,
  FitnessRouteHeatmapPeriodType,
  RouteHeatmapFilterOptions
} from '@/lib/types/database/fitnessRouteHeatmap'
import { FitnessRouteHeatmapPyramid } from '@/lib/types/database/fitnessRouteHeatmapTile'
import { refineHeatmapPeriodKey } from '@/lib/utils/fitnessHeatmapPeriod'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_401,
  ERROR_403,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST,
  HttpMethod.enum.DELETE
]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

const FitnessRouteHeatmapQueryParams = z
  .object({
    activity_type: TrimmedOptionalActivityTypeParam,
    period_type: z.enum(['all_time', 'yearly', 'monthly']),
    period_key: NulFreeString,
    // Bound the raw input to guard against unbounded payloads, but allow more than
    // the 255-char cache-key column: clients may send high-precision coordinates
    // that normalizeRegionParam rounds (to 2 dp) and caps (to MAX_HEATMAP_REGIONS) well
    // under 255 before anything is stored.
    region: z.string().max(1024).optional()
  })
  .superRefine(refineHeatmapPeriodKey)

/**
 * The scope parameters as `searchParams.get` reads them, first value winning,
 * the way the tile route reads the same three: a repeated parameter must not
 * name one heatmap row here and another pyramid there.
 */
const readHeatmapScopeQuery = (searchParams: URLSearchParams) => ({
  activity_type: searchParams.get('activity_type') ?? undefined,
  period_type: searchParams.get('period_type') ?? undefined,
  period_key: searchParams.get('period_key') ?? undefined,
  region: searchParams.get('region') ?? undefined
})

const FitnessRouteHeatmapTriggerBody = z
  .object({
    activity_type: TrimmedOptionalActivityTypeParam,
    period_type: z.enum(['all_time', 'yearly', 'monthly']),
    period_key: NulFreeString,
    // See FitnessRouteHeatmapQueryParams.region: looser raw cap; normalizeRegionParam
    // rounds + caps the stored value under the 255-char column.
    region: z.string().max(1024).optional(),
    retry: z.boolean().optional(),
    // Stop an in-flight (pending/generating) run instead of enqueuing one.
    cancel: z.boolean().optional()
  })
  .superRefine(refineHeatmapPeriodKey)

/**
 * Where the tile pyramid behind a row stands, for the owner only: lets the page
 * say the map is still sharpening while another region's run holds the build,
 * and that a build failed. Null when the row's scope has no pyramid yet (never
 * built, evicted, or a month, which never gets one). The failure reason is
 * left out: it can be a raw error naming internal infrastructure, and the
 * status alone says what the page shows.
 */
const serializeTileBuild = (pyramid: FitnessRouteHeatmapPyramid | null) =>
  pyramid
    ? {
        status: pyramid.status,
        scannedCount: pyramid.scannedCount,
        totalCount: pyramid.totalCount
      }
    : null

// How often a sport or year with no pyramid may be asked to build one.
const TILE_BUILD_RETRY_WINDOW_MS = 60 * 60 * 1000

/**
 * Whether the owner has routes in a sport and year scope, so a trigger for it
 * may build that scope's pyramid. Only what the menus offer can mint one, which
 * bounds the pyramids a caller can ask for to the owner's own sports and years.
 */
const hasRoutesInScope = (
  options: RouteHeatmapFilterOptions,
  {
    activityType,
    periodType,
    periodKey
  }: {
    activityType: string | null
    periodType: FitnessRouteHeatmapPeriodType
    periodKey: string
  }
): boolean => {
  if (periodType === 'monthly') return false
  const year = periodType === 'yearly' ? Number(periodKey) : null
  if (activityType === null) {
    return year !== null && options.years.includes(year)
  }
  const sport = options.sports.find(
    (entry) => entry.activityType === activityType
  )
  if (!sport) return false
  return year === null || sport.years.includes(year)
}

const serializeRouteHeatmap = (
  heatmap: FitnessRouteHeatmap,
  tileSource: HeatmapTileSource | null,
  pyramid: FitnessRouteHeatmapPyramid | null
) => ({
  id: heatmap.id,
  activityType: heatmap.activityType,
  periodType: heatmap.periodType,
  periodKey: heatmap.periodKey,
  region: heatmap.region,
  status: heatmap.status,
  bounds: heatmap.bounds ?? null,
  segments: heatmap.segments,
  activityCount: heatmap.activityCount,
  pointCount: heatmap.pointCount,
  totalCount: heatmap.totalCount,
  cursorOffset: heatmap.cursorOffset,
  isPartial: heatmap.isPartial,
  shareToken: heatmap.shareToken ?? null,
  error: heatmap.error ?? null,
  tileSource,
  tileBuild: serializeTileBuild(pyramid),
  createdAt: heatmap.createdAt,
  updatedAt: heatmap.updatedAt
})

export const GET = traceApiRoute(
  'getAccountFitnessRouteHeatmap',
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
    const parsed = FitnessRouteHeatmapQueryParams.safeParse(
      readHeatmapScopeQuery(url.searchParams)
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

    const heatmap = await database.getFitnessRouteHeatmapByKey({
      actorId: id,
      activityType: activityType ?? null,
      periodType,
      periodKey,
      region: normalizeRegionParam(rawRegion)
    })

    if (!heatmap) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { heatmap: null }
      })
    }

    // The pyramid of this row's scope: the full map, or one of the owner's
    // sport and year pyramids. A month has none, so it pays no query.
    //
    // Best-effort, like the same read on both public pages: tile work must
    // never cost the user the heatmap they can actually see. Letting this throw
    // would trade the whole untiled response for tiles it may not even have.
    const variantKey = pyramidVariantKey({
      activityType: heatmap.activityType ?? null,
      periodType: heatmap.periodType,
      periodKey: heatmap.periodKey
    })
    const pyramid =
      variantKey === null
        ? null
        : await database
            .getFitnessRouteHeatmapPyramid({ actorId: id, variantKey })
            .catch((error) => {
              logger.warn({
                message:
                  'Failed to read the route heatmap pyramid for a heatmap',
                actorId: id,
                variantKey,
                err: toLoggableError(error)
              })
              return null
            })

    // Opening a sport or year map keeps its pyramid among the ones the actor
    // keeps. Only a completed one: a failed or unfinished build serves
    // nothing, and eviction ranks it oldest on purpose. Only `lastOpenedAt`
    // is written, never the build's heartbeat, and at most hourly.
    // Best-effort: a missed touch can only let an often-opened map be evicted
    // a little sooner.
    if (
      pyramid?.status === 'completed' &&
      variantKey !== null &&
      variantKey !== FULL_MAP_PYRAMID_VARIANT
    ) {
      await database
        .touchFitnessRouteHeatmapPyramidOpened({
          actorId: id,
          variantKey,
          openedAt: Date.now()
        })
        .catch((error) => {
          logger.warn({
            message: 'Failed to record opening a route heatmap pyramid',
            actorId: id,
            variantKey,
            err: toLoggableError(error)
          })
        })
    }

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        heatmap: serializeRouteHeatmap(
          heatmap,
          buildHeatmapTileSource(heatmap, pyramid),
          pyramid
        )
      }
    })
  },
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)

export const POST = traceApiRoute(
  'triggerFitnessRouteHeatmap',
  async (req: NextRequest, params: AppRouterParams<Params>) => {
    const requestedAt = Date.now()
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

    const parsed = FitnessRouteHeatmapTriggerBody.safeParse(body)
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
      region: rawRegion,
      retry,
      cancel
    } = parsed.data
    const region = normalizeRegionParam(rawRegion)
    const existing = await database.getFitnessRouteHeatmapByKey({
      actorId: id,
      activityType: activityType ?? null,
      periodType,
      periodKey,
      region,
      includeDeleted: true
    })

    // Cancel stops an in-flight run rather than enqueuing one. The DB method is
    // scoped to the actor and only acts on a non-deleted pending/generating row.
    if (cancel === true) {
      const cancelled =
        existing !== null && !existing.deletedAt
          ? await database.cancelFitnessRouteHeatmapGeneration({
              actorId: id,
              id: existing.id
            })
          : false
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { cancelled }
      })
    }

    const shouldResume =
      existing !== null &&
      !existing.deletedAt &&
      existing.cursorOffset > 0 &&
      (existing.status === 'failed' ||
        (existing.status === 'completed' && existing.isPartial))
    const shouldUseRetryId =
      retry === true &&
      existing !== null &&
      !existing.deletedAt &&
      !shouldResume &&
      (existing.status === 'failed' ||
        existing.status === 'generating' ||
        existing.status === 'cancelled')
    // A sport or year scope builds its own pyramid when the owner has routes
    // in it, so a caller cannot mint pyramids for scopes the menus never offer,
    // or when it already has one: rebuilding is how a pyramid drops a route the
    // owner deleted, down to nothing once no route is left. The full map always
    // builds and a month never does, in the job. Both reads are best-effort: if
    // one fails the run still makes the heatmap, and a later trigger asks again.
    const requestedVariant = pyramidVariantKey({
      activityType: activityType ?? null,
      periodType,
      periodKey
    })
    let buildTiles = false
    let tileBuildJobSuffix = ''
    if (
      requestedVariant !== null &&
      requestedVariant !== FULL_MAP_PYRAMID_VARIANT
    ) {
      const logTileReadFailure = (message: string) => (error: unknown) => {
        logger.error({
          message,
          actorId: id,
          variantKey: requestedVariant,
          err: toLoggableError(error)
        })
        return null
      }
      const [pyramid, hasRoutes] = await Promise.all([
        database
          .getFitnessRouteHeatmapPyramid({
            actorId: id,
            variantKey: requestedVariant
          })
          .catch(
            logTileReadFailure(
              'Failed to read the route heatmap pyramid for a trigger'
            )
          ),
        database
          .getRouteHeatmapFilterOptions({ actorId: id })
          .then((options) =>
            hasRoutesInScope(options, {
              activityType: activityType ?? null,
              periodType,
              periodKey
            })
          )
          .catch(
            logTileReadFailure('Failed to read route heatmap filter options')
          )
      ])
      buildTiles = pyramid !== null || hasRoutes === true

      // A run that asks for tiles is a different job from one that did not:
      // the queue keeps a finished job's id as its dedupe window, so without
      // this a completed row that never got its pyramid (generated before
      // tiles existed, queued while a read above failed, or evicted since)
      // would have every later ask for tiles dropped as a duplicate. The
      // pyramid's own state is in the id, so each state of the build can be
      // asked for once, and anything but a completed one (none at all, a
      // build that failed, or a claim left stale by another region's run)
      // once an hour as well, so a stuck state cannot block it for the whole
      // window. A run stuck generating on THIS row is restarted with `retry`.
      if (buildTiles) {
        const hour = Math.floor(requestedAt / TILE_BUILD_RETRY_WINDOW_MS)
        tileBuildJobSuffix = !pyramid
          ? `:tiles:none:${hour}`
          : pyramid.status === 'completed'
            ? `:tiles:${pyramid.id}:${pyramid.claimSeq}:completed`
            : `:tiles:${pyramid.id}:${pyramid.claimSeq}:${pyramid.status}:${hour}`
      }
    } else if (requestedVariant === FULL_MAP_PYRAMID_VARIANT) {
      // The full map builds its pyramid on every run, so a finished map keeps
      // its plain job id. Only a build that did not finish (failed, cancelled
      // or left generating) needs its state in the id: without it, the
      // owner's Retry under "Couldn't sharpen this map" reuses the id of the
      // run that built the row, and the queue drops it. Like a variant, each
      // such state can be asked for once an hour.
      const pyramid = await database
        .getFitnessRouteHeatmapPyramid({
          actorId: id,
          variantKey: FULL_MAP_PYRAMID_VARIANT
        })
        .catch((error: unknown) => {
          logger.error({
            message: 'Failed to read the route heatmap pyramid for a trigger',
            actorId: id,
            variantKey: FULL_MAP_PYRAMID_VARIANT,
            err: toLoggableError(error)
          })
          return null
        })
      if (pyramid && pyramid.status !== 'completed') {
        const hour = Math.floor(requestedAt / TILE_BUILD_RETRY_WINDOW_MS)
        tileBuildJobSuffix = `:tiles:${pyramid.id}:${pyramid.claimSeq}:${pyramid.status}:${hour}`
      }
    }

    // This row's run is already going. With no pyramid state in its id a
    // second trigger shares the run's job id and the queue drops it; with one
    // the id follows the pyramid,
    // which that run has just claimed, so it would not be dropped, and a
    // second non-resume run would reset the row under the first and fail its
    // build. Answer as queued instead; `retry` is the way to restart one.
    if (
      tileBuildJobSuffix !== '' &&
      retry !== true &&
      existing !== null &&
      !existing.deletedAt &&
      existing.status === 'generating'
    ) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { queued: true },
        responseStatusCode: 202
      })
    }

    const baseJobId =
      id +
      ':route-heatmap:' +
      (activityType ?? 'all') +
      ':' +
      periodType +
      ':' +
      periodKey +
      ':' +
      region
    const jobId = getHashFromString(
      (shouldResume
        ? `${baseJobId}:resume:${existing.id}:${existing.cursorOffset}`
        : shouldUseRetryId
          ? `${baseJobId}:retry:${existing.id}:${crypto.randomUUID()}`
          : existing?.deletedAt
            ? `${baseJobId}:restore:${existing.id}:${existing.deletedAt}`
            : baseJobId) + tileBuildJobSuffix
    )

    try {
      await getQueue().publish({
        id: jobId,
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: {
          actorId: id,
          activityType: activityType ?? null,
          periodType,
          periodKey,
          region,
          requestedAt,
          ...(buildTiles ? { buildTiles: true } : {}),
          ...(shouldResume
            ? { resume: true, cursorOffset: existing.cursorOffset }
            : {})
        }
      })
    } catch {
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
      data: { queued: true },
      responseStatusCode: 202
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
  'deleteAccountFitnessRouteHeatmap',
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
    const parsed = FitnessRouteHeatmapQueryParams.safeParse(
      readHeatmapScopeQuery(url.searchParams)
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

    if (!existing) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: { deleted: false }
      })
    }

    const deleted = await database.deleteFitnessRouteHeatmap({
      actorId: id,
      id: existing.id
    })

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { deleted }
    })
  },
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
