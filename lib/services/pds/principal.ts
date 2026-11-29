import { getPdsConfig } from '@/lib/config/blueskyPds'
import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import { getEffectivePdsRepoStatus } from './effectiveStatus'
import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAccountTakedownError
} from './errors'
import { getMovedToHost } from './moved'

export type PdsPrincipal = { repo: PdsRepo }

/**
 * The hosted repo and actor behind `did`, but only when the account may act on
 * this PDS: the repo belongs to `domain`, that domain's PDS is enabled, the
 * repo's effective status is active (not suspended, disabled, unconfirmed,
 * unapproved or deleting), and the account has not moved out.
 *
 * Throws the atproto account errors later endpoints answer with:
 * `AccountNotFound`, `AccountTakedown` or `AccountDeactivated`.
 */
export const requireActiveHostedPrincipal = async (
  database: Database,
  { did, domain }: { did: string; domain: string }
): Promise<PdsPrincipal> => {
  const normalizedDomain = normalizeServedDomainChoice(domain)
  const domainConfig = normalizedDomain
    ? getPdsConfig()?.[normalizedDomain]
    : undefined
  if (!normalizedDomain || !domainConfig?.enabled) {
    throw new PdsAccountNotFoundError(did)
  }

  const repo = await database.getPdsRepo({ did })
  if (!repo || repo.domain !== normalizedDomain) {
    throw new PdsAccountNotFoundError(did)
  }

  // A repo whose owner row is gone is not found.
  if (!(await database.getActorFromId({ id: repo.actorId }))) {
    throw new PdsAccountNotFoundError(did)
  }

  if (getMovedToHost(repo)) {
    throw new PdsAccountDeactivatedError(did)
  }

  // The owner's and the merged profile's state (blueskyAccount/owner.ts); an
  // owner with no account or an inconsistent merge fails closed as
  // deactivated.
  const status = await getEffectivePdsRepoStatus(database, repo)
  if (status === 'takendown') {
    throw new PdsAccountTakedownError(did)
  }
  if (status === 'deactivated') {
    throw new PdsAccountDeactivatedError(did)
  }
  if (status === 'deleted') {
    throw new PdsAccountNotFoundError(did)
  }
  // Fail closed on any status the code does not know, not only the named ones.
  if (status !== 'active' || repo.status !== 'active') {
    throw new PdsAccountDeactivatedError(did)
  }

  return { repo }
}
