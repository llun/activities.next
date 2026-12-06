import type { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { hasSameOriginProof } from '@/lib/services/guards/sameOriginProof'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import type { Actor } from '@/lib/types/domain/actor'
import { apiErrorResponse } from '@/lib/utils/response'

export type PdsOAuthConsentContext = { actor: Actor; database: Database }

/**
 * The consent API's guard: the same-origin check and signed-in session the
 * hosted app-password routes use, but a signed-out caller gets 401 (the page
 * sends them to sign in) instead of AuthenticatedGuard's redirect, because the
 * page calls this with fetch().
 */
export const withPdsOAuthConsentRoute =
  (
    handler: (
      req: NextRequest,
      context: PdsOAuthConsentContext
    ) => Promise<Response>
  ) =>
  async (req: NextRequest): Promise<Response> => {
    if (!hasSameOriginProof(req)) return apiErrorResponse(403)
    const database = getDatabase()
    if (!database) return apiErrorResponse(401)
    const resolved = await resolveSessionActor(database)
    if (resolved.type === 'unauthenticated') return apiErrorResponse(401)
    if (resolved.type === 'blocked') return apiErrorResponse(403)
    return handler(req, { actor: resolved.actor, database })
  }
