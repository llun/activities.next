import { type Kysely, sql } from 'kysely'
import { randomUUID } from 'node:crypto'

import { generatePublicId } from '@/lib/utils/publicId'

// Moves every live hosted Bluesky account to the new ownership shape
// (lib/database/domains/blueskyAccount/owner.ts): the Bluesky actor row of the
// DID (`https://bsky.app/profile/<did>`, B) owns the repo and carries the
// account of the fediverse profile that hosts it (A), and a
// `bluesky_profile_merges` row joins the two. Data only.
//
// A repo moves when it is not a tombstone, is not already on a Bluesky actor,
// its actor is a local profile (an account and a signing key), and that actor
// has the hosted `bluesky_accounts` row of the same DID, or no row at all and
// a handle (a create whose row write failed). Per repo, in one transaction
// with every other: B is created (with the column values createActor writes
// for a Bluesky actor, copied here so a later schema change cannot break it)
// or checked, gets A's account, and the repo, the hosted account row, its
// follows and its interactions move from A to B; then the merge row. Follow
// and interaction counts are checked after the move. A Bluesky actor row that
// holds a signing key, or that another account owns, stops the migration.
// Left as they are, and served by the readers' fallback: a repo whose actor
// has an outside link, a repo with no hosted row and no handle (a finished
// move-out), a repo whose actor is gone, has no account or has no signing
// key.
//
// No search document is written for a created B, nor rewritten for a row
// that gave up its handle: the search writers read the current schema, which
// a migration must not depend on. `yarn search:reindex` after the upgrade
// adds them (docs/setup.md).
// Tombstones keep their `deleted:<did>` key; one still on a profile gets it.
//
// Nothing touches the repo's blocks, records, events, signing key, PLC
// identity, publicIds, statuses, Home rows or notifications. `up` finds no
// candidates a second time; `down` moves every merged account back to its
// profile and leaves created B rows, tombstone keys and the usernames of rows
// that gave up a handle as they are.

const PROFILE_PREFIX = 'https://bsky.app/profile/'
const TAG = '[migrate_hosted_bluesky_ownership]'

// oxlint-disable-next-line typescript/no-explicit-any
type Db = Kysely<any>

const countRows = async (
  db: Db,
  table: 'bluesky_follows' | 'bluesky_interactions',
  actorId: string
): Promise<number> => {
  const row = await db
    .selectFrom(table)
    .select(sql<number>`count(*)`.as('count'))
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

/**
 * Moves one hosted repo from its profile to the Bluesky actor of its DID.
 * Exported for the fixture that seeds the new shape in tests
 * (lib/stub/hostedBlueskyOwnership.ts), so they run on migrated data.
 */
export const moveHostedRepoToBlueskyOwner = async (
  db: Db,
  {
    did,
    apActorId,
    accountId,
    handle: rawHandle
  }: { did: string; apActorId: string; accountId: string; handle: string }
): Promise<string> => {
  const owner = `${PROFILE_PREFIX}${did}`
  const handle = rawHandle.toLowerCase()

  const existing = await db
    .selectFrom('actors')
    .select(['network', 'accountId', 'privateKey'])
    .where('id', '=', owner)
    .executeTakeFirst()
  if (existing) {
    if (
      existing.network !== 'bluesky' ||
      existing.privateKey ||
      (existing.accountId && existing.accountId !== accountId)
    ) {
      throw new Error(
        `${TAG} ${owner} is not a Bluesky actor this account can own`
      )
    }
  } else {
    // Free the handle from any other Bluesky row: its username becomes its
    // own DID, as upsertBlueskyActor's releaseHandle does.
    const holders = await db
      .selectFrom('actors')
      .select('id')
      .where(sql`lower(${sql.ref('username')})`, '=', handle)
      .where('domain', '=', 'bsky.app')
      .where('network', '=', 'bluesky')
      .execute()
    for (const holder of holders) {
      await db
        .updateTable('actors')
        .set({
          username: String(holder.id).slice(PROFILE_PREFIX.length),
          updatedAt: new Date()
        })
        .where('id', '=', holder.id)
        .execute()
    }
    const now = new Date()
    await db
      .insertInto('actors')
      .values({
        id: owner,
        publicId: generatePublicId(now.getTime()),
        type: 'Person',
        username: handle,
        domain: 'bsky.app',
        accountId: null,
        settings: JSON.stringify({
          followersUrl: '',
          inboxUrl: '',
          sharedInboxUrl: '',
          manuallyApprovesFollowers: false
        }),
        publicKey: '',
        deletionStatus: null,
        deletionScheduledAt: null,
        network: 'bluesky',
        createdAt: now,
        updatedAt: now
      })
      .execute()
  }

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

  const onOwner = await db
    .selectFrom('bluesky_accounts')
    .select('did')
    .where('actorId', '=', owner)
    .executeTakeFirst()
  if (onOwner) {
    throw new Error(`${TAG} ${owner} already has a bluesky_accounts row`)
  }
  await db
    .updateTable('bluesky_accounts')
    .set({ actorId: owner })
    .where('actorId', '=', apActorId)
    .where('did', '=', did)
    .execute()

  for (const table of ['bluesky_follows', 'bluesky_interactions'] as const) {
    const before = await countRows(db, table, apActorId)
    if ((await countRows(db, table, owner)) > 0) {
      throw new Error(`${TAG} ${owner} already has ${table} rows`)
    }
    await db
      .updateTable(table)
      .set({ actorId: owner })
      .where('actorId', '=', apActorId)
      .execute()
    const after = await countRows(db, table, owner)
    if (after !== before) {
      throw new Error(
        `${TAG} ${table} moved ${after} of ${before} rows for ${did}`
      )
    }
  }

  await db
    .insertInto('bluesky_profile_merges')
    .values({
      apActorId,
      blueskyActorId: owner,
      generation: randomUUID(),
      createdAt: new Date()
    })
    .execute()
  return owner
}

/** Moves one merged account back to its profile (the reverse of the above). */
export const moveHostedRepoToProfile = async (
  db: Db,
  { apActorId, blueskyActorId }: { apActorId: string; blueskyActorId: string }
): Promise<void> => {
  await db
    .updateTable('pds_repos')
    .set({ actorId: apActorId })
    .where('actorId', '=', blueskyActorId)
    .where('status', '!=', 'deleted')
    .execute()
  for (const table of [
    'bluesky_accounts',
    'bluesky_follows',
    'bluesky_interactions'
  ] as const) {
    await db
      .updateTable(table)
      .set({ actorId: apActorId })
      .where('actorId', '=', blueskyActorId)
      .execute()
  }
  await db
    .updateTable('actors')
    .set({ accountId: null })
    .where('id', '=', blueskyActorId)
    .execute()
  await db
    .deleteFrom('bluesky_profile_merges')
    .where('apActorId', '=', apActorId)
    .where('blueskyActorId', '=', blueskyActorId)
    .execute()
}

export const up = async (db: Db): Promise<void> => {
  const repos = await db
    .selectFrom('pds_repos')
    .select(['did', 'actorId', 'handle', 'status'])
    .orderBy('did')
    .execute()
  for (const repo of repos) {
    const did = String(repo.did)
    const actorId = String(repo.actorId)
    if (repo.status === 'deleted') {
      if (!actorId.startsWith('deleted:')) {
        await db
          .updateTable('pds_repos')
          .set({ actorId: `deleted:${did}` })
          .where('did', '=', did)
          .execute()
        console.log(`${TAG} ${did}: tombstone re-keyed`)
      }
      continue
    }
    if (actorId.startsWith(PROFILE_PREFIX)) {
      console.log(`${TAG} ${did}: skipped, already owned by its Bluesky actor`)
      continue
    }
    const actor = await db
      .selectFrom('actors')
      .select(['accountId', 'privateKey'])
      .where('id', '=', actorId)
      .executeTakeFirst()
    if (!actor?.accountId) {
      console.log(`${TAG} ${did}: skipped, its actor is gone or has no account`)
      continue
    }
    if (!actor.privateKey) {
      console.log(`${TAG} ${did}: skipped, its actor is not a local profile`)
      continue
    }
    const row = await db
      .selectFrom('bluesky_accounts')
      .select(['did', 'authType', 'handle'])
      .where('actorId', '=', actorId)
      .executeTakeFirst()
    if (row && row.authType !== 'hosted') {
      console.log(`${TAG} ${did}: skipped, its actor has an outside link`)
      continue
    }
    if (row && row.did !== did) {
      console.log(
        `${TAG} ${did}: skipped, its actor's hosted row is another DID`
      )
      continue
    }
    const handle: string | null = row?.handle ?? repo.handle ?? null
    if (!handle) {
      console.log(`${TAG} ${did}: skipped, no hosted row and no handle`)
      continue
    }
    await moveHostedRepoToBlueskyOwner(db, {
      did,
      apActorId: actorId,
      accountId: String(actor.accountId),
      handle
    })
    console.log(`${TAG} ${did}: moved to ${PROFILE_PREFIX}${did}`)
  }
}

export const down = async (db: Db): Promise<void> => {
  const merges = await db
    .selectFrom('bluesky_profile_merges')
    .select(['apActorId', 'blueskyActorId'])
    .orderBy('apActorId')
    .execute()
  for (const merge of merges) {
    await moveHostedRepoToProfile(db, {
      apActorId: String(merge.apActorId),
      blueskyActorId: String(merge.blueskyActorId)
    })
    console.log(
      `${TAG} ${merge.blueskyActorId}: moved back to ${merge.apActorId}`
    )
  }
}
