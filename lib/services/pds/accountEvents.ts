import { getPdsRepoStatusActor } from '@/lib/database/domains/blueskyAccount/owner'
import { appendPdsEvent, getPdsRepo } from '@/lib/database/domains/pds/queries'
import type { PdsEvent, PdsRepoStatus } from '@/lib/database/domains/pds/types'
import type { Db } from '@/lib/database/kysely'

import { resolveEffectivePdsRepoStatus } from './effectiveStatus'
import { getMovedToHost } from './moved'

// Appends `#account` events for a hosted repo from the database layer and the
// actor-deletion job. Kept out of `events.ts` (which imports `@atproto/repo`)
// so CommonJS callers can reach it: the CBOR encoder is loaded lazily with a
// bare package specifier, which stays native under tsx/cjs.

export type PdsAccountEventStatus =
  Exclude<PdsRepoStatus, 'active'> | 'deleted' | 'suspended'

/**
 * DAG-CBOR-encodes a sync-1.1 `#account` event payload. `status` is only
 * written when the account is inactive, matching `formatPdsAccountEvent`.
 */
export const encodePdsAccountEvent = async ({
  did,
  active,
  status,
  time = new Date().toISOString()
}: {
  did: string
  active: boolean
  status?: PdsAccountEventStatus
  time?: string
}): Promise<Uint8Array> => {
  const { encode } = await import('@atproto/lex-cbor')
  const payload: Record<string, unknown> = { did, active, time }
  if (!active && status) {
    payload.status = status
  }
  return encode(payload as Parameters<typeof encode>[0])
}

/**
 * Appends an `#account` event for the hosted repo of `did`, or of the actor
 * (its owner's, see blueskyAccount/owner.ts), if there is one that is not
 * already deleted. Returns the appended event, or null when there is
 * nothing to append to.
 *
 * `requireEffectiveActive` skips a repo whose effective status is not
 * `active` (`resolveEffectivePdsRepoStatus`: stored status `active`, and the
 * actor and account not suspended, disabled, deleting, unapproved or
 * unconfirmed); the moderation layer uses it when lifting a block, so a repo
 * still held by another block or turned off by its owner is not announced as
 * active.
 */
export const appendPdsAccountStatusEvent = async (
  db: Db,
  {
    active,
    status,
    requireEffectiveActive = false,
    ...target
  }: ({ actorId: string } | { did: string }) & {
    active: boolean
    status?: PdsAccountEventStatus
    requireEffectiveActive?: boolean
  }
): Promise<PdsEvent | null> => {
  const repo = await getPdsRepo(
    db,
    'did' in target ? { did: target.did } : { actorId: target.actorId }
  )
  if (!repo || repo.status === 'deleted' || getMovedToHost(repo) !== null) {
    return null
  }
  const effective =
    requireEffectiveActive || (!active && status === 'deactivated')
      ? resolveEffectivePdsRepoStatus(
          repo,
          await getPdsRepoStatusActor(db, { did: repo.did })
        )
      : null
  if (requireEffectiveActive && effective !== 'active') return null
  const payload = await encodePdsAccountEvent({
    did: repo.did,
    active,
    // A repo moderation took down stays announced as taken down.
    status: !active && effective === 'takendown' ? 'takendown' : status
  })
  return appendPdsEvent(db, { did: repo.did, type: 'account', payload })
}
