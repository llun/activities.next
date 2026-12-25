// Actors as Mastodon Account entities, and the profile directory.
import { sql } from 'kysely'

import { getActorCountersByActorId } from '@/lib/database/domains/actor/counters'
import {
  EMPTY_ACTOR_COUNTERS,
  asSQLActor,
  getMastodonAccountFromSQLActor,
  getSettings
} from '@/lib/database/domains/actor/rows'
import type {
  GetActorFromIdParams,
  GetActorsFromIdsParams,
  GetLocalActorsParams,
  MastodonAccountOptions
} from '@/lib/database/domains/actor/types'
import {
  getPdsRepoStatusActors,
  validMerges
} from '@/lib/database/domains/blueskyAccount/owner'
import type { PdsRepoStatus } from '@/lib/database/domains/pds/types'
import type { Db } from '@/lib/database/kysely'
import { selectInChunks } from '@/lib/database/kysely/inList'
import { isActorDiscoverable } from '@/lib/database/kysely/visibility/discoverable'
import { isActorListedInScope } from '@/lib/database/kysely/visibility/domainScope'
import {
  isHostedPdsDomainEnabled,
  resolveEffectivePdsRepoStatus
} from '@/lib/services/pds/effectiveStatus'
import type { Mastodon } from '@/lib/types/activitypub'
import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'
import { BLUESKY_PROFILE_PREFIX, isBlueskyId } from '@/lib/utils/blueskyId'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'

// A local profile merged with a hosted Bluesky account shows that account to
// a Mastodon app as one more profile field, added here while the merge lasts:
// it is not one of the owner's fields and not in `source.fields`. The rule is
// getMergedBlueskyActor's: for a signed-in viewer, while neither half is
// suspended and the account is not disabled; signed out (`signedIn` false,
// the default), only while the hosted account is active, as on the web
// (decision 3; isHostedBlueskyActorPublic).
const getMergedBlueskyFields = async (
  db: Db,
  sqlActors: Iterable<{
    id: string
    privateKey?: string | null
    suspendedAt?: unknown
  }>,
  signedIn: boolean
): Promise<Map<string, Mastodon.Account['fields'][number]>> => {
  const profileIds = [...sqlActors]
    .filter((actor) => Boolean(actor.privateKey) && !actor.suspendedAt)
    .map((actor) => actor.id)
  if (profileIds.length === 0) return new Map()
  const merges = await selectInChunks(
    db,
    profileIds,
    (chunk) =>
      validMerges(db)
        .select([
          'bluesky_profile_merges.apActorId as profileId',
          'bluesky_profile_merges.blueskyActorId',
          'mergeOwner.username as handle'
        ])
        .innerJoin('accounts', 'accounts.id', 'mergeProfile.accountId')
        .where('bluesky_profile_merges.apActorId', 'in', chunk)
        .where('mergeProfile.suspendedAt', 'is', null)
        .where('mergeOwner.suspendedAt', 'is', null)
        .where('accounts.disabledAt', 'is', null)
        .execute(),
    // validMerges binds a few literals of its own.
    5
  )
  const rows = signedIn ? merges : await activeHostedMerges(db, merges)
  return new Map(
    rows.map((row) => [
      row.profileId,
      {
        name: 'Bluesky',
        value: escapeHtml(`@${row.handle}`),
        verified_at: null
      }
    ])
  )
}

// The merges whose hosted repo is effectively active, on a domain whose PDS
// is on, and belongs to the merge's Bluesky actor: isHostedBlueskyActorPublic,
// in bulk.
const activeHostedMerges = async <T extends { blueskyActorId: string }>(
  db: Db,
  merges: T[]
): Promise<T[]> => {
  if (merges.length === 0) return merges
  const dids = merges.map(({ blueskyActorId }) =>
    blueskyActorId.slice(BLUESKY_PROFILE_PREFIX.length)
  )
  const [repos, states] = await Promise.all([
    selectInChunks(db, dids, (chunk) =>
      db
        .selectFrom('pds_repos')
        .select(['did', 'actorId', 'status', 'domain'])
        .$narrowType<{ status: PdsRepoStatus }>()
        .where('did', 'in', chunk)
        .execute()
    ),
    getPdsRepoStatusActors(db, { dids })
  ])
  const repoByDid = new Map(repos.map((repo) => [repo.did, repo]))
  return merges.filter(({ blueskyActorId }, index) => {
    const repo = repoByDid.get(dids[index])
    return (
      repo?.actorId === blueskyActorId &&
      isHostedPdsDomainEnabled(repo.domain) &&
      resolveEffectivePdsRepoStatus(repo, states.get(dids[index]) ?? null) ===
        'active'
    )
  })
}

// One Account per requested id that has an actor row, in request order. A
// repeated id yields its Account again.
export const getMastodonActors = async (
  db: Db,
  actorIds: string[],
  { signedIn = false }: MastodonAccountOptions = {}
): Promise<Mastodon.Account[]> => {
  const uniqueActorIds = [...new Set(actorIds)]
  if (uniqueActorIds.length === 0) return []

  const rows = await db
    .selectFrom('actors')
    .selectAll()
    .$narrowType<{ id: string }>()
    .where('id', 'in', uniqueActorIds)
    .execute()
  if (rows.length === 0) return []

  const sqlActorById = new Map(rows.map((row) => [row.id, asSQLActor(row)]))

  // Remote actors that moved: serialize the target only when its row is
  // already stored here (no remote fetch). A target is not followed further.
  // Bluesky rows are never valid ActivityPub move targets.
  const movedToById = new Map<string, string>()
  for (const sqlActor of sqlActorById.values()) {
    const movedTo = getSettings(sqlActor).movedTo
    if (
      movedTo &&
      movedTo !== sqlActor.id &&
      !sqlActor.suspendedAt &&
      !isBlueskyId(movedTo) &&
      !isBlueskyHostUrl(movedTo)
    ) {
      movedToById.set(sqlActor.id, movedTo)
    }
  }
  // Reuse rows already loaded for the batch; query only the missing targets.
  const missingTargetIds = [...new Set(movedToById.values())].filter(
    (targetId) => !sqlActorById.has(targetId)
  )
  const extraTargetRows =
    missingTargetIds.length > 0
      ? await db
          .selectFrom('actors')
          .selectAll()
          .$narrowType<{ id: string }>()
          .where('id', 'in', missingTargetIds)
          .execute()
      : []
  const targetSqlActorById = new Map(sqlActorById)
  for (const row of extraTargetRows) {
    targetSqlActorById.set(row.id, asSQLActor(row))
  }

  const [countersByActorId, mergedBlueskyFields] = await Promise.all([
    getActorCountersByActorId(db, [
      ...sqlActorById.keys(),
      ...extraTargetRows.map((row) => row.id)
    ]),
    getMergedBlueskyFields(db, sqlActorById.values(), signedIn)
  ])
  const movedAccountById = new Map(
    [...new Set(movedToById.values())].flatMap((targetId) => {
      const target = targetSqlActorById.get(targetId)
      // Mastodon hides `moved` for a suspended or deleted target; Bluesky rows
      // are also excluded so already-stored `movedTo` pointers never embed one.
      return target &&
        !target.suspendedAt &&
        !target.deletionStatus &&
        target.network !== 'bluesky' &&
        !isBlueskyId(target.id)
        ? [
            [
              targetId,
              getMastodonAccountFromSQLActor(
                target,
                countersByActorId.get(targetId) ?? EMPTY_ACTOR_COUNTERS
              )
            ] as const
          ]
        : []
    })
  )

  return actorIds.flatMap((id) => {
    const sqlActor = sqlActorById.get(id)
    if (!sqlActor) return []
    const account = getMastodonAccountFromSQLActor(
      sqlActor,
      countersByActorId.get(id) ?? EMPTY_ACTOR_COUNTERS,
      movedAccountById.get(movedToById.get(id) ?? '')
    )
    const blueskyField = mergedBlueskyFields.get(id)
    return blueskyField
      ? { ...account, fields: [...account.fields, blueskyField] }
      : account
  })
}

export const getMastodonActor = async (
  db: Db,
  actorId: string,
  options?: MastodonAccountOptions
): Promise<Mastodon.Account | null> =>
  (await getMastodonActors(db, [actorId], options))[0] ?? null

export const getMastodonActorFromId = (
  db: Db,
  { id, signedIn }: GetActorFromIdParams & MastodonAccountOptions
) => getMastodonActor(db, id, { signedIn })

export const getMastodonActorsFromIds = (
  db: Db,
  { ids, signedIn }: GetActorsFromIdsParams & MastodonAccountOptions
) => getMastodonActors(db, ids, { signedIn })

export const getLocalMastodonActors = async (
  db: Db,
  {
    localDomain,
    limit = 40,
    offset = 0,
    order = 'active',
    local = true,
    scope
  }: GetLocalActorsParams
): Promise<Mastodon.Account[]> => {
  // Actors store the bare host in `domain`, but callers may pass a configured
  // host that includes a scheme (e.g. `https://example.com`). Normalize so the
  // comparison matches.
  const normalizedDomain = localDomain.includes('://')
    ? new URL(localDomain).host
    : localDomain

  const rows = await db
    .selectFrom('actors')
    .select('actors.id')
    .$narrowType<{ id: string }>()
    // The directory never lists suspended or silenced actors on any surface.
    .where('actors.suspendedAt', 'is', null)
    .where('actors.silencedAt', 'is', null)
    // Nor a profile being deleted, nor one whose account here cannot act yet
    // or any more: disabled, waiting for approval, or with its email still
    // unconfirmed (Mastodon's directory lists confirmed, approved accounts).
    .where('actors.deletionStatus', 'is', null)
    .leftJoin('accounts', 'accounts.id', 'actors.accountId')
    .where((eb) =>
      eb.or([
        eb('accounts.id', 'is', null),
        eb.and([
          eb('accounts.disabledAt', 'is', null),
          eb('accounts.approvedAt', 'is not', null),
          eb.or([
            eb('accounts.verificationCode', 'is', null),
            eb('accounts.verificationCode', '=', ''),
            eb('accounts.emailVerified', '=', true)
          ])
        ])
      ])
    )
    // Bluesky accounts are for signed-in viewers, and one user's Home sync
    // would otherwise fill everyone's directory with the people they follow.
    .where('actors.network', 'is', null)
    // Leave out accounts that opted out of discovery before LIMIT/OFFSET so
    // directory pages are never returned short.
    .where(isActorDiscoverable(db, 'actors'))
    .$if(Boolean(scope), (qb) =>
      qb.where((eb) => isActorListedInScope(eb, 'actors', scope!))
    )
    // local=false lists every known profile (Mastodon's default directory);
    // local=true keeps only this server's account-backed actors.
    .$if(local, (qb) =>
      qb
        .where('actors.domain', '=', normalizedDomain)
        .where('actors.accountId', 'is not', null)
    )
    // Even the all-profiles view must not expose internal system actors —
    // the headless federation signer and any other local actor with no
    // backing account (accountId null on the local domain). Remote actors
    // (foreign domain) and local account-backed actors are still listed.
    .$if(!local, (qb) =>
      qb.where((eb) =>
        eb.not(
          eb.and([
            eb('actors.domain', '=', normalizedDomain),
            eb('actors.accountId', 'is', null)
          ])
        )
      )
    )
    // `active` sorts by the persisted `actors.lastStatusAt` (maintained inside
    // the status create/delete transactions). Actors who have never posted
    // (NULL) sort last on both SQLite and PostgreSQL: `is null` yields false
    // (0) before true (1), the portable NULLS LAST pattern; the newest account
    // breaks ties.
    .$if(order === 'active', (qb) =>
      qb
        .orderBy(sql`${sql.ref('actors.lastStatusAt')} is null`)
        .orderBy('actors.lastStatusAt', 'desc')
    )
    .orderBy('actors.createdAt', 'desc')
    .limit(limit)
    .offset(offset)
    .execute()

  return getMastodonActors(
    db,
    rows.map((row) => row.id)
  )
}
