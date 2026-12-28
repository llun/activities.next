import { cache } from 'react'

import { getBaseURL } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getRoutePoints } from '@/lib/fitness/plannedRoute/geometry'
import {
  getDomainDisplayName,
  getDomainOwnName
} from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { isActorModerationBlocked } from '@/lib/services/guards/accountState'

import { SharedRouteView, buildSharedRouteView } from './sharedRouteView'

export interface SharedRoutePageData {
  view: SharedRouteView
  /** The visited domain's name, for the card's `og:site_name`. */
  siteName: string
  /** Its own name, for the logo and the footer; null while it has none. */
  domainName: string | null
  /** Whether the page offers a sign-up call to action. */
  signupOpen: boolean
}

/**
 * Loads the public shared route, or null when the token resolves to nothing
 * this surface may publish. Memoized per request with React `cache` because
 * `generateMetadata` and the page body both read it.
 *
 * Nothing here logs: the token is the capability, and a log line carrying it
 * would hand the route to anyone who can read the logs.
 */
export const loadSharedRoute = cache(
  async (token: string): Promise<SharedRoutePageData | null> => {
    const database = getDatabase()
    if (!database) return null

    const route = await database.getFitnessPlannedRouteByShareToken({
      shareToken: token
    })
    if (!route || getRoutePoints(route.route).length < 2) return null

    // A missing owner is a refusal, and so is a suspended actor or a disabled
    // account: the token is a capability the owner handed out, and a moderation
    // action withdraws it, the same answer a revoked token gets (as on the
    // shared heatmap page).
    const owner = await database
      .getActorFromId({ id: route.actorId })
      .catch(() => null)
    if (!owner || isActorModerationBlocked(owner)) return null

    let origin: string
    try {
      origin = new URL(route.actorId).origin
    } catch {
      origin = getBaseURL()
    }

    const [identity, signUpDomain] = await Promise.all([
      getVisitedDomainIdentity(),
      getVisitedSignUpDomain(database)
    ])

    return {
      view: buildSharedRouteView({
        route,
        owner: {
          name: owner.name,
          username: owner.username,
          domain: owner.domain
        },
        origin,
        token
      }),
      siteName: getDomainDisplayName(identity),
      domainName: getDomainOwnName(identity),
      signupOpen: signUpDomain.open
    }
  }
)
