import { randomUUID } from 'node:crypto'

import { upsertBlueskyActor } from '@/lib/database/domains/bluesky/queries'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { getMovedToHost } from '@/lib/services/pds/moved'

// Writes the new ownership shape of a hosted Bluesky identity (owner.ts): the
// Bluesky actor row of the DID (B) owns the repo and carries the account of
// the fediverse profile (A) that hosts it, and a `bluesky_profile_merges` row
// joins the two. Both run inside the caller's transaction, so the repo, B and
// the merge row commit together.

/**
 * Makes B the owner of a hosted DID for the local profile `apActorId`:
 * creates or updates B, gives it A's account and joins the two with a merge
 * row (a fresh generation). Calling it again for the same pair changes
 * nothing. Throws when A is not a local profile, when B is not a Bluesky
 * actor, holds a signing key or belongs to another account, or when A is merged with another
 * Bluesky identity that still has a live repo (one hosted account per
 * profile). Returns B's id.
 */
export const establishHostedOwnership = async (
  db: Db,
  {
    did,
    apActorId,
    handle
  }: { did: string; apActorId: string; handle: string | null }
): Promise<string> =>
  inTransaction(db, async (trx) => {
    const owner = blueskyActorId(did)
    const profile = await trx
      .selectFrom('actors')
      .select(['accountId', 'privateKey'])
      .where('id', '=', apActorId)
      .executeTakeFirst()
    if (!profile?.accountId || !profile.privateKey) {
      throw new Error(
        `Hosted Bluesky owner needs a local profile: ${apActorId}`
      )
    }

    // A row under a Bluesky id that holds a signing key is never a Bluesky
    // actor this server may own.
    const existing = await trx
      .selectFrom('actors')
      .select('privateKey')
      .where('id', '=', owner)
      .executeTakeFirst()
    if (existing?.privateKey) {
      throw new Error(`Bluesky actor ${owner} has a signing key`)
    }
    // A handle-less repo's actor takes its DID as username, the name an
    // unverified handle gets.
    await upsertBlueskyActor(trx, { did, handle: handle ?? did })
    const ownerRow = await trx
      .selectFrom('actors')
      .select(['network', 'accountId'])
      .where('id', '=', owner)
      .executeTakeFirst()
    if (
      ownerRow?.network !== 'bluesky' ||
      (ownerRow.accountId && ownerRow.accountId !== profile.accountId)
    ) {
      throw new Error(`Bluesky actor ${owner} cannot be owned by ${apActorId}`)
    }

    const merges = await trx
      .selectFrom('bluesky_profile_merges')
      .select(['apActorId', 'blueskyActorId'])
      .where((eb) =>
        eb.or([
          eb('apActorId', '=', apActorId),
          eb('blueskyActorId', '=', owner)
        ])
      )
      .execute()
    for (const merge of merges) {
      if (merge.apActorId === apActorId && merge.blueskyActorId === owner) {
        continue
      }
      // A merge left by an older image's delete (one that did not end the
      // ownership) gives way; one whose identity still has a live repo does
      // not.
      const live = await trx
        .selectFrom('pds_repos')
        .select('did')
        .where('actorId', '=', merge.blueskyActorId)
        .where('status', '!=', 'deleted')
        .executeTakeFirst()
      if (live || merge.apActorId !== apActorId) {
        throw new Error(
          `${merge.apActorId} is already merged with ${merge.blueskyActorId}`
        )
      }
      await endOwnershipOf(trx, merge.blueskyActorId, apActorId)
    }

    await trx
      .updateTable('actors')
      .set({ accountId: profile.accountId })
      .where('id', '=', owner)
      .execute()
    if (
      !merges.some(
        (merge) =>
          merge.apActorId === apActorId && merge.blueskyActorId === owner
      )
    ) {
      await trx
        .insertInto('bluesky_profile_merges')
        .values({
          apActorId,
          blueskyActorId: owner,
          generation: randomUUID(),
          createdAt: new Date()
        })
        .execute()
    }
    return owner
  })

// Ends the ownership of B for the profile `apActorId`. A merge naming another
// profile is not this profile's to end, so nothing changes then.
const endOwnershipOf = async (trx: Db, owner: string, apActorId: string) => {
  const merge = await trx
    .selectFrom('bluesky_profile_merges')
    .select('apActorId')
    .where('blueskyActorId', '=', owner)
    .executeTakeFirst()
  if (merge && merge.apActorId !== apActorId) return

  // What B holds as owner: its hosted account row goes, with that DID's
  // stored session and B's follows and interactions; an outside link (one an
  // older image wrote through the merge) goes back to the profile with them.
  const row = await trx
    .selectFrom('bluesky_accounts')
    .select(['did', 'authType'])
    .where('actorId', '=', owner)
    .executeTakeFirst()
  if (row?.authType === 'hosted') {
    await trx
      .deleteFrom('bluesky_sessions')
      .where('did', '=', row.did)
      .execute()
  }
  for (const table of [
    'bluesky_accounts',
    'bluesky_follows',
    'bluesky_interactions'
  ] as const) {
    if (row && row.authType !== 'hosted') {
      await trx
        .updateTable(table)
        .set({ actorId: apActorId })
        .where('actorId', '=', owner)
        .execute()
    } else {
      await trx.deleteFrom(table).where('actorId', '=', owner).execute()
    }
  }

  await trx
    .deleteFrom('bluesky_profile_merges')
    .where('blueskyActorId', '=', owner)
    .execute()
  // B stays as an ordinary cached Bluesky actor.
  await trx
    .updateTable('actors')
    .set({ accountId: null })
    .where('id', '=', owner)
    .execute()
  if (!merge) return
  // A repo still live here (the copy a finished move-out leaves) goes back to
  // its profile, the shape such a copy had before step 3, so the profile can
  // still see and delete it.
  await trx
    .updateTable('pds_repos')
    .set({ actorId: apActorId })
    .where('actorId', '=', owner)
    .where('status', '!=', 'deleted')
    .execute()
}

/**
 * Ends the profile `apActorId`'s ownership of a hosted DID: deletes the merge
 * row, B's hosted account row (with its stored session, follows and
 * interactions), clears B's account (B stays as an ordinary cached Bluesky
 * actor), moves an outside link left on B back to the profile and hands a
 * repo still live (a moved copy) back to the profile. Called when the hosted
 * account is deleted, moves out, is purged with its profile or is left behind
 * as an orphan. Does nothing when the merge names another profile.
 */
export const endHostedOwnership = async (
  db: Db,
  { did, apActorId }: { did: string; apActorId: string }
): Promise<void> =>
  inTransaction(db, (trx) =>
    endOwnershipOf(trx, blueskyActorId(did), apActorId)
  )

/**
 * Ends a merge an interrupted or older delete left behind: the profile's
 * Bluesky identity has no live repo (none, a tombstone, or a copy whose
 * identity moved away) and no hosted account row. Answers whether it ended
 * one; a merge whose identity is still hosted here is left alone.
 */
export const clearStaleHostedOwnership = async (
  db: Db,
  { apActorId }: { apActorId: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const merge = await trx
      .selectFrom('bluesky_profile_merges')
      .select('blueskyActorId')
      .where('apActorId', '=', apActorId)
      .executeTakeFirst()
    if (!merge) return false
    const repos = await trx
      .selectFrom('pds_repos')
      .select(['domain', 'handle', 'plcOperation'])
      .where('actorId', '=', merge.blueskyActorId)
      .where('status', '!=', 'deleted')
      .execute()
    const hosted = await trx
      .selectFrom('bluesky_accounts')
      .select('did')
      .where('actorId', '=', merge.blueskyActorId)
      .where('authType', '=', 'hosted')
      .executeTakeFirst()
    if (hosted || repos.some((repo) => getMovedToHost(repo) === null)) {
      return false
    }
    await endOwnershipOf(trx, merge.blueskyActorId, apActorId)
    return true
  })

export const blueskyOwnershipQueries = { clearStaleHostedOwnership }
