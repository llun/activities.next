import { getPdsConfig } from '@/lib/config/blueskyPds'
import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import { resolveEffectivePdsRepoStatus } from './effectiveStatus'
import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAccountTakedownError
} from './errors'
import { getMovedToHost } from './moved'

export type PdsPrincipal = { repo: PdsRepo }

/** The account statuses a signed-in session may still read about itself. */
export type PdsSessionStatus = 'active' | 'deactivated' | 'takendown'

/**
 * The hosted repo behind `did` and its account status, for the session
 * methods only (createSession, getSession, refreshSession), which answer an
 * inactive account with `active: false` so the app shows its own screen. The
 * repo belongs to `domain`, that domain's PDS is enabled, the owner row
 * exists and the account has not moved out; an effective status of
 * `deactivated` (turned off, deleting, unconfirmed, unapproved) or `takendown`
 * (suspended, disabled) is returned, not thrown.
 *
 * Throws `AccountNotFound` (deleted, PDS off, another domain) or
 * `AccountDeactivated` (moved out, a broken owner link, or a status the code
 * does not know).
 */
export const getHostedSessionPrincipal = async (
  database: Database,
  { did, domain }: { did: string; domain: string }
): Promise<PdsPrincipal & { status: PdsSessionStatus }> => {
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
  // A deleted repo is not found, whatever its owner's state.
  if (repo.status === 'deleted') {
    throw new PdsAccountNotFoundError(did)
  }

  // The owner's and the merged profile's state (blueskyAccount/owner.ts). No
  // state (an owner with no account, an unmerged network owner, a merge whose
  // profile belongs to another account) is a broken owner link: no session.
  const statusActor = await database.getPdsRepoStatusActor({ did })
  if (!statusActor) {
    throw new PdsAccountDeactivatedError(did)
  }
  const status = resolveEffectivePdsRepoStatus(repo, statusActor)
  if (status === 'deleted') {
    throw new PdsAccountNotFoundError(did)
  }
  if (status === 'takendown' || status === 'deactivated') {
    return { repo, status }
  }
  // Fail closed on any status the code does not know, not only the named ones.
  if (status !== 'active' || repo.status !== 'active') {
    throw new PdsAccountDeactivatedError(did)
  }

  return { repo, status }
}

/**
 * The hosted repo and actor behind `did`, but only when the account may act on
 * this PDS: `getHostedSessionPrincipal`'s checks, and its status is active
 * (not suspended, disabled, unconfirmed, unapproved or deleting).
 *
 * Throws the atproto account errors later endpoints answer with:
 * `AccountNotFound`, `AccountTakedown` or `AccountDeactivated`.
 */
export const requireActiveHostedPrincipal = async (
  database: Database,
  params: { did: string; domain: string }
): Promise<PdsPrincipal> => {
  const { repo, status } = await getHostedSessionPrincipal(database, params)
  if (status === 'takendown') {
    throw new PdsAccountTakedownError(params.did)
  }
  if (status !== 'active') {
    throw new PdsAccountDeactivatedError(params.did)
  }
  return { repo }
}
