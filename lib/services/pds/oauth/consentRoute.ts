import type { NextRequest } from 'next/server'

import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import { hasSameOriginProof } from '@/lib/services/guards/sameOriginProof'
import type { Actor } from '@/lib/types/domain/actor'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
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
    const session = await getServerAuthSession()
    if (!database || !session?.user?.email) return apiErrorResponse(401)
    const actor = await getActorFromSession(database, session)
    if (!actor) return apiErrorResponse(401)
    if (isActorModerationBlocked(actor) || isActorConfirmationPending(actor)) {
      return apiErrorResponse(403)
    }
    return handler(req, { actor, database })
  }
