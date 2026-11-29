import { randomUUID } from 'node:crypto'

import { upsertBlueskyActor } from '@/lib/database/domains/bluesky/queries'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { blueskyActorId } from '@/lib/services/bluesky/records'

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
 * actor or belongs to another account, or when A is merged with another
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
      await endOwnershipOf(trx, merge.blueskyActorId)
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

const endOwnershipOf = async (trx: Db, owner: string) => {
  const merge = await trx
    .selectFrom('bluesky_profile_merges')
    .select('apActorId')
    .where('blueskyActorId', '=', owner)
    .executeTakeFirst()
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
    .set({ actorId: merge.apActorId })
    .where('actorId', '=', owner)
    .where('status', '!=', 'deleted')
    .execute()
}

/**
 * Ends the ownership of a hosted DID: deletes its merge row and clears B's
 * account (B stays as an ordinary cached Bluesky actor), and hands a repo
 * still live (a moved copy) back to the profile. Called when the hosted
 * account is deleted, moves out, is purged with its profile or is left
 * behind as an orphan. Does nothing on the old shape.
 */
export const endHostedOwnership = async (
  db: Db,
  { did }: { did: string }
): Promise<void> =>
  inTransaction(db, (trx) => endOwnershipOf(trx, blueskyActorId(did)))
