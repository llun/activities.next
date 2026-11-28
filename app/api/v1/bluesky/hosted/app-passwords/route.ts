import type { NextRequest } from 'next/server'
import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { MAX_APP_PASSWORD_NAME_LENGTH } from '@/lib/services/pds/appPasswords'
import {
  createHostedAppPassword,
  listHostedAppPasswords,
  revokeHostedAppPassword
} from '@/lib/services/pds/hostedAppPasswords'
import {
  checkCurrentPassword,
  hostedBlueskyRouteResponse
} from '@/lib/services/pds/routeResponse'
import type { Actor } from '@/lib/types/domain/actor'
import type { HttpMethod } from '@/lib/utils/http-headers'
import { apiCorsError, apiResponse } from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

const METHODS: HttpMethod[] = ['GET', 'POST', 'DELETE']

// A profile without a site password confirms with a sign-in this recent.
const RECENT_SIGN_IN_MS = 10 * 60 * 1000

const CreateBody = z.object({
  name: z.string().trim().min(1).max(MAX_APP_PASSWORD_NAME_LENGTH),
  privileged: z.boolean(),
  currentPassword: z.string().min(1).optional()
})

const RevokeBody = z.object({ name: z.string().trim().min(1) })

const NO_PASSWORD_MESSAGE =
  'Sign out and sign in again with your passkey, then create the app password.'

// A new app password is a credential for the account, so a hijacked session
// alone must not mint one: the site password, or for a profile without one, a
// web session signed in within the last few minutes.
const confirmOwner = async (
  req: NextRequest,
  database: Database,
  actor: Actor,
  currentPassword: string | undefined
): Promise<Response | null> => {
  if (actor.account?.passwordHash) {
    return checkCurrentPassword(req, actor, currentPassword, METHODS)
  }
  // The guard already resolved this session; the lookup is cached.
  const resolved = await resolveSessionActor(database)
  const createdAt =
    resolved.type === 'actor' && resolved.actor.id === actor.id
      ? resolved.session.session?.createdAt
      : undefined
  const signedInAt = createdAt ? new Date(createdAt).getTime() : NaN
  if (
    Number.isFinite(signedInAt) &&
    Date.now() - signedInAt <= RECENT_SIGN_IN_MS
  ) {
    return null
  }
  return apiResponse({
    req,
    allowedMethods: METHODS,
    data: { error: NO_PASSWORD_MESSAGE },
    responseStatusCode: 403
  })
}

export const GET = traceApiRoute(
  'listHostedBlueskyAppPasswords',
  AuthenticatedGuard(async (req, { currentActor, database }) =>
    hostedBlueskyRouteResponse(req, METHODS, () =>
      listHostedAppPasswords({ database, actor: currentActor })
    )
  )
)

export const POST = traceApiRoute(
  'createHostedBlueskyAppPassword',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    const parsed = CreateBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return apiCorsError(req, METHODS, 400)
    const refused = await confirmOwner(
      req,
      database,
      currentActor,
      parsed.data.currentPassword
    )
    if (refused) return refused
    const response = await hostedBlueskyRouteResponse(req, METHODS, () =>
      createHostedAppPassword({
        database,
        actor: currentActor,
        name: parsed.data.name,
        privileged: parsed.data.privileged
      })
    )
    // The answer carries the password once; nothing may keep a copy.
    response.headers.set('Cache-Control', 'no-store')
    return response
  })
)

export const DELETE = traceApiRoute(
  'revokeHostedBlueskyAppPassword',
  AuthenticatedGuard(async (req, { currentActor, database }) => {
    const parsed = RevokeBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return apiCorsError(req, METHODS, 400)
    return hostedBlueskyRouteResponse(req, METHODS, () =>
      revokeHostedAppPassword({
        database,
        actor: currentActor,
        name: parsed.data.name
      })
    )
  })
)
