// Decision 3: a signed-out visitor may see the Bluesky posts and profile of
// an account hosted on this server, and nothing else from Bluesky. Every
// signed-out surface that serves a hosted account asks this once per actor.
import { cache } from 'react'

import type { Database } from '@/lib/database/types'
import {
  isHostedPdsDomainEnabled,
  resolveEffectivePdsRepoStatus
} from '@/lib/services/pds/effectiveStatus'
import { BLUESKY_DID_PATTERN } from '@/lib/utils/accountHandle'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'

const readHostedBlueskyActorPublic = async (
  database: Database,
  actorId: string
): Promise<boolean> => {
  if (!actorId.startsWith(BLUESKY_PROFILE_PREFIX)) return false
  const did = actorId.slice(BLUESKY_PROFILE_PREFIX.length)
  if (!BLUESKY_DID_PATTERN.test(did)) return false
  const [repo, state] = await Promise.all([
    database.getPdsRepo({ did }),
    database.getPdsRepoStatusActor({ did })
  ])
  return (
    repo?.actorId === actorId &&
    isHostedPdsDomainEnabled(repo.domain) &&
    resolveEffectivePdsRepoStatus(repo, state) === 'active'
  )
}

/**
 * Whether `actorId` is a Bluesky actor whose repo this server hosts, on a
 * domain whose PDS is on, and whose effective status is `active`
 * (`resolveEffectivePdsRepoStatus`): the repo is on, neither the actor nor its
 * merged profile is suspended or being deleted, and the account is approved,
 * confirmed and not disabled. A repo that moved out is `deactivated`, and so
 * is one whose Bluesky actor has lost its merge row (`getPdsRepoStatusActors`),
 * so neither passes. The repo must belong to this very actor row, which
 * `getPdsRepoStatusActors` only answers for when the row has an account.
 *
 * Read paths only; memoized per request in a page render (React `cache`,
 * positional arguments). Route handlers have no React request scope, so a
 * loop over statuses passes a `HostedBlueskyMemo` instead.
 */
export const isHostedBlueskyActorPublic = cache(readHostedBlueskyActorPublic)

/** One request's answers, by Bluesky actor id. */
export type HostedBlueskyMemo = Map<string, Promise<boolean>>

/** isHostedBlueskyActorPublic, asked at most once per actor in `memo`. */
export const isHostedBlueskyActorPublicIn = (
  memo: HostedBlueskyMemo | undefined,
  database: Database,
  actorId: string
): Promise<boolean> => {
  if (!memo) return isHostedBlueskyActorPublic(database, actorId)
  let answer = memo.get(actorId)
  if (!answer) {
    answer = isHostedBlueskyActorPublic(database, actorId)
    memo.set(actorId, answer)
  }
  return answer
}
