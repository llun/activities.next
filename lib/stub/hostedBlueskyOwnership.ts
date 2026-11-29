import { randomUUID } from 'node:crypto'

import type { Db } from '@/lib/database/kysely'
import type { Database } from '@/lib/database/types'
import { blueskyActorId } from '@/lib/services/bluesky/records'

// Moves a hosted account seeded in the old shape (repo, account row, follows
// and interactions on the fediverse profile) to the new one: the Bluesky
// actor of the DID owns them, carries the profile's accountId, and a merge
// row joins the two. Step 3's ownership migration does this to real data;
// tests use it to prove a reader is right on both shapes. Returns the
// Bluesky actor's id.
export const mergeHostedBlueskyOwnership = async (
  database: Database,
  db: Db,
  { apActorId, did }: { apActorId: string; did: string }
): Promise<string> => {
  const repo = await db
    .selectFrom('pds_repos')
    .select('handle')
    .where('did', '=', did)
    .executeTakeFirstOrThrow()
  const owner = blueskyActorId(did)
  await database.upsertBlueskyActor({ did, handle: repo.handle ?? did })
  const { accountId } = await db
    .selectFrom('actors')
    .select('accountId')
    .where('id', '=', apActorId)
    .executeTakeFirstOrThrow()
  await db
    .updateTable('actors')
    .set({ accountId })
    .where('id', '=', owner)
    .execute()
  await db
    .updateTable('pds_repos')
    .set({ actorId: owner })
    .where('did', '=', did)
    .execute()
  await db
    .updateTable('bluesky_accounts')
    .set({ actorId: owner })
    .where('actorId', '=', apActorId)
    .where('did', '=', did)
    .execute()
  for (const table of ['bluesky_follows', 'bluesky_interactions'] as const) {
    await db
      .updateTable(table)
      .set({ actorId: owner })
      .where('actorId', '=', apActorId)
      .execute()
  }
  await db
    .insertInto('bluesky_profile_merges')
    .values({ apActorId, blueskyActorId: owner, generation: randomUUID() })
    .execute()
  return owner
}
