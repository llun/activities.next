import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import {
  deserializeRegions,
  getRegionBounds,
  normalizeRegionParam
} from '@/lib/fitness/regions'
import {
  parseTileBatchQuery,
  serveHeatmapTiles
} from '@/lib/services/fitness-files/heatmapTiles/serveTiles'
import { parseHeatmapVariantQuery } from '@/lib/services/fitness-files/heatmapTiles/variantQuery'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { AppRouterParams } from '@/lib/services/guards/types'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  ERROR_401,
  ERROR_403,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

/**
 * Only the region is validated here. The zoom, the tile list and `v` go through
 * `parseTileBatchQuery`, which the public tiles route shares — see its docblock
 * for why one parser rather than two — and the sport and year through
 * `parseHeatmapVariantQuery`.
 *
 * It is read with `searchParams.get`, not through `Object.fromEntries`, so a
 * repeated parameter resolves the same way everything else on this route does.
 * Region is the one SCOPE-BEARING parameter here, which is exactly the case the
 * shared parser exists to keep the two routes from disagreeing about.
 */
const FitnessRouteHeatmapTilesRegion = z.string().max(1024).nullable()

export const GET = traceApiRoute(
  'getAccountFitnessRouteHeatmapTiles',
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
    const parsed = FitnessRouteHeatmapTilesRegion.safeParse(
      url.searchParams.get('region')
    )
    const query = parseTileBatchQuery(url.searchParams)
    const variant = parseHeatmapVariantQuery(url.searchParams)
    if (!parsed.success || !query || !variant) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    // The pyramid the request names: the full map, or one of the owner's
    // sport and year pyramids. One that was never built (or was evicted)
    // answers version 0 with no tiles, as an unbuilt full map always has.
    const pyramid = await database.getFitnessRouteHeatmapPyramid({
      actorId: id,
      variantKey: variant.variantKey
    })

    // The owner may see every tile, so clipping here is not a privacy boundary
    // — it is what makes a region-scoped view show the same extent the stored
    // heatmap for that region does, rather than the whole world behind it.
    //
    // There is deliberately no `isFullMapHeatmap` gate to match the public
    // route's: every pyramid here is the caller's own, so the sport and year
    // can come from the request. The public route takes its scope from the
    // shared row and never reads these parameters.
    const served = await serveHeatmapTiles({
      database,
      pyramid,
      z: query.z,
      tiles: query.tiles,
      regionBounds: getRegionBounds(
        deserializeRegions(normalizeRegionParam(parsed.data))
      ),
      stripPrivacy: false
    })

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: served
    })
  },
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
