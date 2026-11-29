import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import { getFallbackMutedAccount } from '@/lib/services/accounts/getFallbackMutedAccount'
import { getMuteExpiresAt } from '@/lib/services/accounts/getMuteExpiresAt'
import { OAuthGuardAnyScope } from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { Scope } from '@/lib/types/database/operations'
import type { MutedAccount } from '@/lib/types/mastodon/account/mutedAccount'
import { HttpMethod } from '@/lib/utils/http-headers'
import { buildPaginationLinkHeader } from '@/lib/utils/paginationLinkHeader'
import { apiResponse, defaultOptions } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]
const MAX_LIMIT = 80

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'getMutes',
  OAuthGuardAnyScope(
    [Scope.enum.read, Scope.enum['read:mutes']],
    async (req, { database, currentActor }) => {
      const url = new URL(req.url)
      const parsedLimit = parseInt(
        url.searchParams.get('limit') || `${PER_PAGE_LIMIT}`,
        10
      )
      const limit =
        Number.isSafeInteger(parsedLimit) && parsedLimit > 0
          ? Math.min(parsedLimit, MAX_LIMIT)
          : PER_PAGE_LIMIT

      const mutes = await database.getMutes({
        actorId: currentActor.id,
        limit,
        maxId: url.searchParams.get('max_id'),
        minId: url.searchParams.get('min_id'),
        sinceId: url.searchParams.get('since_id')
      })

      const targetActorIds = mutes.map((mute) => mute.targetActorId)
      const hydratedAccounts =
        targetActorIds.length > 0
          ? await database.getMastodonActorsFromIds({
              ids: targetActorIds,
              signedIn: true
            })
          : []
      const accountsByUrl = new Map(
        hydratedAccounts.map((account) => [account.url, account])
      )
      // MutedAccount = Account + mute_expires_at. The fallback already carries
      // the field; hydrated accounts get it layered on from the mute row here.
      const accounts = mutes.map((mute): MutedAccount => {
        const hydrated = accountsByUrl.get(mute.targetActorId)
        if (!hydrated) return getFallbackMutedAccount(mute)
        return { ...hydrated, mute_expires_at: getMuteExpiresAt(mute) }
      })

      const additionalHeaders = buildPaginationLinkHeader({
        host: headerHost(req.headers),
        path: '/api/v1/mutes',
        limit,
        nextMaxId: mutes.length === limit ? mutes[mutes.length - 1].id : null,
        prevMinId: mutes.length > 0 ? mutes[0].id : null
      })

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: accounts,
        additionalHeaders
      })
    }
  )
)
