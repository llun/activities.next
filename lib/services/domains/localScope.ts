import { headers } from 'next/headers'
import { cache } from 'react'

import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import type { Database } from '@/lib/database/types'
import { headerHost } from '@/lib/services/guards/headerHost'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import { getEnvDomains } from './envDomains'
import { ensureServedDomainsFresh } from './servedDomainSnapshot'

type PaidDomainReader = Pick<Database, 'getPaidDomainNames'>

/**
 * The paid domains: the served domains whose row names a plan. The primary can
 * never be one. Read from the table on every call, not from the served-domain
 * snapshot: that one leaves out ACTIVITIES_TRUSTED_HOSTS rows (stored off) and
 * empties when it goes stale, which would mix the domains again.
 */
const getPaidDomains = async (
  database: PaidDomainReader
): Promise<string[]> => {
  const domains = await database.getPaidDomainNames()
  if (domains.length === 0) return domains
  const { primary } = getEnvDomains()
  return domains.filter((domain) => domain !== primary)
}

/** The normalised `domain` when it is a paid domain, else null. */
export const getPaidDomain = async (
  database: PaidDomainReader,
  domain: string | null | undefined
): Promise<string | null> => {
  const normalized = normalizeServedDomainChoice(domain)
  if (!normalized || normalized === getEnvDomains().primary) return null
  return (await getPaidDomains(database)).includes(normalized)
    ? normalized
    : null
}

/**
 * Whose local profiles the views of `host` show (`LocalDomainScope`); null when
 * no domain sells a plan, and then nothing changes. `host` must come from
 * `headerHost` (trust-filtered). Throws when the table cannot be read: a view
 * must not fall back to showing everyone.
 */
export const getLocalDomainScope = async (
  database: PaidDomainReader,
  host: string | null | undefined
): Promise<LocalDomainScope | null> => {
  const paid = await getPaidDomains(database)
  if (paid.length === 0) return null
  const visited = normalizeServedDomainChoice(host)
  return visited && paid.includes(visited)
    ? { only: visited }
    : { except: paid }
}

/** Whether `domain` is on the side `scope` shows. */
export const isInLocalDomainScope = (
  domain: string,
  scope: LocalDomainScope
): boolean => {
  const name = domain.toLowerCase()
  return 'only' in scope ? name === scope.only : !scope.except.includes(name)
}

/** `getLocalDomainScope` of the domain the current page request arrived on. */
export const getVisitedLocalDomainScope = cache(
  async (database: Database): Promise<LocalDomainScope | null> => {
    await ensureServedDomainsFresh()
    return getLocalDomainScope(database, headerHost(await headers()))
  }
)

/** A cache key part: equal for two hosts only when they show the same profiles. */
export const getLocalDomainScopeKey = (
  scope: LocalDomainScope | null
): string => (scope ? JSON.stringify(scope) : '')
