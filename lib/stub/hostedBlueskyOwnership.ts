import type { Db } from '@/lib/database/kysely'
import type { Database } from '@/lib/database/types'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import {
  moveHostedRepoToBlueskyOwner,
  moveHostedRepoToProfile
} from '@/migrations/20261129020255_migrate_hosted_bluesky_ownership'

// Hosted accounts are created in the new shape (the Bluesky actor of the DID
// owns the repo, account row, follows and interactions, carries the profile's
// accountId, and a merge row joins the two). These put one account in either
// shape with the ownership migration's own per-repo steps, so a test proves a
// reader is right on both, and on migrated data.

/**
 * The new shape. An account seeded in the old shape is moved the way the
 * migration moves it; one already in the new shape is left alone. Returns
 * the Bluesky actor's id.
 */
export const mergeHostedBlueskyOwnership = async (
  _database: Database,
  db: Db,
  { apActorId, did }: { apActorId: string; did: string }
): Promise<string> => {
  const owner = blueskyActorId(did)
  const repo = await db
    .selectFrom('pds_repos')
    .select(['handle', 'actorId'])
    .where('did', '=', did)
    .executeTakeFirstOrThrow()
  if (repo.actorId === owner) return owner
  const row = await db
    .selectFrom('bluesky_accounts')
    .select('handle')
    .where('actorId', '=', apActorId)
    .where('did', '=', did)
    .executeTakeFirst()
  const { accountId } = await db
    .selectFrom('actors')
    .select('accountId')
    .where('id', '=', apActorId)
    .executeTakeFirstOrThrow()
  return moveHostedRepoToBlueskyOwner(db, {
    did,
    apActorId,
    accountId: accountId as string,
    handle: row?.handle ?? repo.handle ?? did
  })
}

/**
 * The old shape: the profile owns the repo, account row, follows and
 * interactions, and no merge row exists (the migration's `down` for one
 * account). Returns the profile's id.
 */
export const splitHostedBlueskyOwnership = async (
  db: Db,
  { apActorId, did }: { apActorId: string; did: string }
): Promise<string> => {
  await moveHostedRepoToProfile(db, {
    apActorId,
    blueskyActorId: blueskyActorId(did)
  })
  return apActorId
}
