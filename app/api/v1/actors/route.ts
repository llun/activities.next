import crypto from 'crypto'
import { promisify } from 'util'
import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { ProfileLimitReachedError } from '@/lib/database/domains/account/types'
import { localUsernameSchema } from '@/lib/services/accounts/localUsername'
import { getAccountEntitlements } from '@/lib/services/billing/entitlements'
import {
  getActorDomainRules,
  getAddableActorDomains,
  resolveActorDomain
} from '@/lib/services/domains/actorDomains'
import { filterActorDomainsForAccount } from '@/lib/services/domains/signUpDomain'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import {
  HTTP_STATUS,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const generateKeyPair = promisify(crypto.generateKeyPair)

const CreateActorRequest = z.object({
  username: localUsernameSchema,
  domain: z.string().min(1).optional()
})

export const GET = traceApiRoute(
  'getActors',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    if (!currentActor.account) {
      return apiErrorResponse(HTTP_STATUS.UNAUTHORIZED)
    }

    const actors = await database.getActorsForAccount({
      accountId: currentActor.account.id
    })

    const actorsList = actors.map((actor) => ({
      id: actor.id,
      username: actor.username,
      domain: actor.domain,
      name: actor.name,
      iconUrl: actor.iconUrl,
      deletionStatus: actor.deletionStatus ?? null,
      deletionScheduledAt: actor.deletionScheduledAt ?? null
    }))

    return apiResponse({
      req,
      allowedMethods: ['GET', 'POST'],
      data: actorsList
    })
  })
)

export const POST = traceApiRoute(
  'createActor',
  AuthenticatedGuard(async (req, context) => {
    const { currentActor, database } = context

    if (!currentActor.account) {
      return apiErrorResponse(HTTP_STATUS.UNAUTHORIZED)
    }

    const body = await req.json().catch(() => null)
    const parsed = CreateActorRequest.safeParse(body)

    if (!parsed.success) {
      return apiErrorResponse(HTTP_STATUS.BAD_REQUEST)
    }

    const { username } = parsed.data
    const config = getConfig()
    const [{ federation }, addableDomains] = await Promise.all([
      getResolvedServerSettings(database),
      getAddableActorDomains(database)
    ])
    const requestedDomain =
      parsed.data.domain ?? currentActor.domain ?? headerHost(req.headers)
    const domain = resolveActorDomain(
      requestedDomain,
      getActorDomainRules(config, federation.allowActorDomains, addableDomains)
    )

    if (
      !domain ||
      !(
        await filterActorDomainsForAccount(database, currentActor.account.id, [
          domain
        ])
      ).length
    ) {
      return apiResponse({
        req,
        allowedMethods: ['GET', 'POST'],
        data: { error: 'Domain is not allowed' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    const { limits } = await getAccountEntitlements(
      database,
      currentActor.account.id
    )
    const profileLimitResponse = () =>
      apiResponse({
        req,
        allowedMethods: ['GET', 'POST'],
        data: {
          error: `Your plan includes ${limits?.maxProfiles} ${limits?.maxProfiles === 1 ? 'profile' : 'profiles'}`
        },
        responseStatusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY
      })
    if (limits) {
      const actors = await database.getActorsForAccount({
        accountId: currentActor.account.id
      })
      if (actors.length >= limits.maxProfiles) return profileLimitResponse()
    }

    // Actors are stored on the normalised domain, but a row written before
    // that may carry the raw spelling (`llun.social:443`, `Llun.Social`), so
    // the name is taken if it exists under either.
    const rawDomain = requestedDomain.trim()
    const usernameExists =
      (await database.isUsernameExists({ username, domain })) ||
      (rawDomain !== domain &&
        (await database.isUsernameExists({ username, domain: rawDomain })))
    if (usernameExists) {
      return apiResponse({
        req,
        allowedMethods: ['GET', 'POST'],
        data: { error: 'Username already exists' },
        responseStatusCode: HTTP_STATUS.BAD_REQUEST
      })
    }

    const { publicKey, privateKey } = await generateKeyPair('rsa', {
      modulusLength: 4096,
      publicKeyEncoding: {
        type: 'spki',
        format: 'pem'
      },
      privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem'
      }
    })

    let actorId: string
    try {
      actorId = await database.createActorForAccount({
        accountId: currentActor.account.id,
        username,
        domain,
        publicKey,
        privateKey,
        maxProfiles: limits?.maxProfiles
      })
    } catch (error) {
      // Another request took the last place since the check above.
      if (error instanceof ProfileLimitReachedError) {
        return profileLimitResponse()
      }
      throw error
    }

    return apiResponse({
      req,
      allowedMethods: ['GET', 'POST'],
      data: { id: actorId, username, domain },
      responseStatusCode: HTTP_STATUS.OK
    })
  })
)
