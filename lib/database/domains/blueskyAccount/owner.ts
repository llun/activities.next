import { type Expression, sql } from 'kysely'

import type { BlueskyProfileMerge } from '@/lib/database/domains/blueskyAccount/types'
import type { Db } from '@/lib/database/kysely'
import { chunkArray, getWhereInBatchSize } from '@/lib/database/kysely/inList'
import type { PdsRepoStatusActor } from '@/lib/services/pds/effectiveStatus'
import { logger } from '@/lib/utils/logger'

// A hosted Bluesky identity has three roles that used to be one actor id:
// - the owner, whose account state decides whether the repo is active: the
//   actor `pds_repos.actorId` and the hosted `bluesky_accounts.actorId` name;
// - the hosting profile, the fediverse profile whose domain, username, e-mail
//   and admin role decide the hosting policy and handle eligibility;
// - the viewer, the profile whose Home, notifications and cross-posts the
//   Bluesky features act for.
// On the old shape all three are the fediverse profile (A). On the new shape
// the owner is the Bluesky actor row of the DID (B, with B.accountId set) and
// a `bluesky_profile_merges` row joins it to A, which stays the hosting
// profile and the viewer. Both expressions below return the id they are given
// when no merge row exists, so the same query is right on either shape.
//
// Only a merge row whose two actors fit is followed: the profile a keyed local
// actor and the owner a keyless Bluesky actor, both on the same account. Any
// other row (on two accounts, a disowned owner) is ignored, and the id given
// answers for itself.

type ActorIdOperand = string | Expression<string>

const operand = (id: ActorIdOperand) =>
  typeof id === 'string' ? sql.val(id) : id

const validMerges = (db: Db) =>
  db
    .selectFrom('bluesky_profile_merges')
    .innerJoin(
      'actors as mergeProfile',
      'mergeProfile.id',
      'bluesky_profile_merges.apActorId'
    )
    .innerJoin(
      'actors as mergeOwner',
      'mergeOwner.id',
      'bluesky_profile_merges.blueskyActorId'
    )
    .where('mergeProfile.accountId', 'is not', null)
    .whereRef('mergeOwner.accountId', '=', 'mergeProfile.accountId')
    .where('mergeProfile.privateKey', 'is not', null)
    .where('mergeProfile.privateKey', '<>', '')
    .where('mergeOwner.network', '=', 'bluesky')
    .where((eb) =>
      eb.or([
        eb('mergeOwner.privateKey', 'is', null),
        eb('mergeOwner.privateKey', '=', '')
      ])
    )

/** The owner of an acting actor (A → B): who holds its Bluesky rows. */
export const blueskyOwnerIdOf = (db: Db, id: ActorIdOperand) =>
  db.fn.coalesce(
    validMerges(db)
      .select('bluesky_profile_merges.blueskyActorId')
      .where('bluesky_profile_merges.apActorId', '=', operand(id)),
    operand(id)
  )

/** The hosting profile and viewer of an owner (B → A). */
export const blueskyHostingProfileIdOf = (db: Db, id: ActorIdOperand) =>
  db.fn.coalesce(
    validMerges(db)
      .select('bluesky_profile_merges.apActorId')
      .where('bluesky_profile_merges.blueskyActorId', '=', operand(id)),
    operand(id)
  )

export const getBlueskyProfileMerge = async (
  db: Db,
  params: { apActorId: string } | { blueskyActorId: string }
): Promise<BlueskyProfileMerge | null> => {
  const query = db
    .selectFrom('bluesky_profile_merges')
    .select(['apActorId', 'blueskyActorId', 'generation', 'createdAt'])
  const row = await (
    'apActorId' in params
      ? query.where('apActorId', '=', params.apActorId)
      : query.where('blueskyActorId', '=', params.blueskyActorId)
  ).executeTakeFirst()
  return row ? { ...row, createdAt: Number(row.createdAt) } : null
}

export const getBlueskyOwnerActorId = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<string> => {
  const row = await db
    .selectNoFrom(blueskyOwnerIdOf(db, actorId).as('id'))
    .executeTakeFirst()
  return row?.id ?? actorId
}

export const getBlueskyHostingProfileId = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<string> => {
  const row = await db
    .selectNoFrom(blueskyHostingProfileIdOf(db, actorId).as('id'))
    .executeTakeFirst()
  return row?.id ?? actorId
}

/**
 * The actor and account state that decides each repo's effective status
 * (`resolveEffectivePdsRepoStatus`), by DID: the owner's account, and the
 * owner's suspension and deletion, or the merged fediverse profile's when
 * the owner has none. While merged, suspending or deleting the profile takes
 * the Bluesky identity down too. Fails closed (null, read as `deactivated`)
 * when the owner row is missing or has no account, when the owner is a
 * Bluesky actor with no merge row, when the merge row names a profile that no
 * longer exists or is not a local profile, or when the two rows belong to
 * different accounts. A DID with no repo is missing from the map.
 */
export const getPdsRepoStatusActors = async (
  db: Db,
  { dids }: { dids: string[] }
): Promise<Map<string, PdsRepoStatusActor | null>> => {
  const result = new Map<string, PdsRepoStatusActor | null>()
  const unique = [...new Set(dids)]
  for (const chunk of chunkArray(unique, getWhereInBatchSize(db))) {
    const rows = await db
      .selectFrom('pds_repos')
      .leftJoin('actors as owner', 'owner.id', 'pds_repos.actorId')
      .leftJoin('accounts', 'accounts.id', 'owner.accountId')
      .leftJoin(
        'bluesky_profile_merges',
        'bluesky_profile_merges.blueskyActorId',
        'pds_repos.actorId'
      )
      .leftJoin(
        'actors as profile',
        'profile.id',
        'bluesky_profile_merges.apActorId'
      )
      .select([
        'pds_repos.did',
        'pds_repos.actorId',
        'owner.id as ownerId',
        'owner.accountId as ownerAccountId',
        'owner.suspendedAt as ownerSuspendedAt',
        'owner.deletionStatus as ownerDeletionStatus',
        'owner.network as ownerNetwork',
        'bluesky_profile_merges.apActorId as mergedProfileId',
        'profile.id as profileId',
        'profile.accountId as profileAccountId',
        'profile.suspendedAt as profileSuspendedAt',
        'profile.deletionStatus as profileDeletionStatus',
        'profile.privateKey as profileKey',
        'accounts.id as accountId',
        'accounts.approvedAt',
        'accounts.disabledAt',
        'accounts.verificationCode',
        'accounts.emailVerified'
      ])
      .where('pds_repos.did', 'in', chunk)
      .execute()
    for (const row of rows) {
      if (!row.ownerId || !row.accountId) {
        result.set(row.did, null)
        continue
      }
      const merged = row.mergedProfileId !== null
      // An account-owned Bluesky actor acts only through a merged profile.
      if (row.ownerNetwork === 'bluesky' && !merged) {
        result.set(row.did, null)
        continue
      }
      if (
        merged &&
        (!row.profileId ||
          !row.profileKey ||
          row.profileAccountId !== row.accountId)
      ) {
        if (row.profileId && row.profileAccountId !== row.accountId) {
          logger.error({
            message: 'Merged Bluesky profile belongs to another account',
            did: row.did,
            ownerId: row.actorId,
            profileId: row.profileId
          })
        }
        result.set(row.did, null)
        continue
      }
      result.set(row.did, {
        suspendedAt: row.ownerSuspendedAt ?? row.profileSuspendedAt ?? null,
        deletionStatus:
          row.ownerDeletionStatus || row.profileDeletionStatus || null,
        account: {
          approvedAt: row.approvedAt,
          disabledAt: row.disabledAt,
          verificationCode: row.verificationCode,
          emailVerified: row.emailVerified
        }
      })
    }
  }
  return result
}

/** One repo's form of `getPdsRepoStatusActors`. */
export const getPdsRepoStatusActor = async (
  db: Db,
  { did }: { did: string }
): Promise<PdsRepoStatusActor | null> =>
  (await getPdsRepoStatusActors(db, { dids: [did] })).get(did) ?? null

export const blueskyOwnerQueries = {
  getBlueskyProfileMerge,
  getBlueskyOwnerActorId,
  getBlueskyHostingProfileId,
  getPdsRepoStatusActor,
  getPdsRepoStatusActors
}
