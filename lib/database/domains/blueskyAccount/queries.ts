import { type Selectable, sql } from 'kysely'

import {
  blueskyHostingProfileIdOf,
  blueskyOwnerIdOf,
  getBlueskyOwnerActorId
} from '@/lib/database/domains/blueskyAccount/owner'
import {
  clearStaleHostedOwnership,
  endHostedOwnership
} from '@/lib/database/domains/blueskyAccount/ownership'
import type {
  BlueskyAccount,
  BlueskyAuthType,
  SaveBlueskyAccountParams
} from '@/lib/database/domains/blueskyAccount/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { BlueskyAccounts } from '@/lib/database/kysely/db'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { isLocalActorAt } from '@/lib/database/kysely/visibility/localActor'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'

const toAccount = (row: Selectable<BlueskyAccounts>): BlueskyAccount => ({
  actorId: row.actorId,
  did: row.did,
  handle: row.handle,
  pdsUrl: row.pdsUrl,
  authType: row.authType as BlueskyAuthType,
  domainHandle: Boolean(row.domainHandle),
  instanceHandle: row.instanceHandle ?? null,
  lastSyncedAt: row.lastSyncedAt ? getCompatibleTime(row.lastSyncedAt) : null,
  syncError: row.syncError ?? null,
  notificationsSeenAt: row.notificationsSeenAt
    ? getCompatibleTime(row.notificationsSeenAt)
    : null,
  crosspostByDefault: Boolean(row.crosspostByDefault),
  homeOpenedAt: row.homeOpenedAt ? getCompatibleTime(row.homeOpenedAt) : null,
  createdAt: getCompatibleTime(row.createdAt),
  updatedAt: getCompatibleTime(row.updatedAt)
})

// Every function here that takes an acting `actorId` reads and writes the row
// of its owner (owner.ts): the profile itself on the old shape, the Bluesky
// actor it is merged with on the new one. Callers keep passing the profile.
export const getBlueskyAccount = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<BlueskyAccount | null> => {
  const row = await db
    .selectFrom('bluesky_accounts')
    .selectAll()
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .executeTakeFirst()
  return row ? toAccount(row) : null
}

export const getBlueskyAccountByDid = async (
  db: Db,
  { did }: { did: string }
): Promise<BlueskyAccount | null> => {
  const row = await db
    .selectFrom('bluesky_accounts')
    .selectAll()
    .where('did', '=', did)
    .executeTakeFirst()
  return row ? toAccount(row) : null
}

// Actors who may hold the claim on `host` now, with an admin account, neither
// disabled nor suspended: the one profile the domain names as its bare-handle
// holder (Admin › Served domains, on any served domain), or, when it names
// none, a profile on that domain (an actor can move to another). A claim whose
// holder lost any of that answers nothing and can be taken.
const eligibleClaimHolderIds = (db: Db, host: string) => {
  // A named actor that no longer exists names nobody, so the domain's own
  // admins hold it again (the admin page shows the field empty then).
  const named = db
    .selectFrom('domains')
    .innerJoin('actors', 'actors.id', 'domains.blueskyBareHandleActorId')
    .select('domains.blueskyBareHandleActorId')
    .where('domains.domain', '=', host)
  return (
    db
      .selectFrom('actors')
      .innerJoin('accounts', 'accounts.id', 'actors.accountId')
      .select('actors.id')
      .where((eb) =>
        eb.or([
          eb('actors.id', 'in', named),
          eb.and([
            eb.not(eb.exists(named)),
            // Rows written before domains were normalized may keep their
            // spelling.
            eb(sql`lower(${sql.ref('actors.domain')})`, '=', host)
          ])
        ])
      )
      .where('accounts.role', '=', 'admin')
      .where('accounts.disabledAt', 'is', null)
      .where('actors.suspendedAt', 'is', null)
      // Nor is its Bluesky owner (owner.ts) suspended, when it has a merged one.
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('actors as holderOwner')
              .select('holderOwner.id')
              .where(
                'holderOwner.id',
                '=',
                blueskyOwnerIdOf(db, sql.ref<string>('actors.id'))
              )
              .where('holderOwner.suspendedAt', 'is not', null)
          )
        )
      )
  )
}

// Whether `actorId` is an eligible holder of `host` now (above). A hosted
// Bluesky account on the bare domain answers for it only while this holds,
// the same rule as a linked account's claim. A repo's or account row's owner
// is judged by its hosting profile, so either may be passed.
export const isEligibleInstanceHandleHolder = async (
  db: Db,
  { actorId, host }: { actorId: string; host: string }
): Promise<boolean> =>
  Boolean(
    await eligibleClaimHolderIds(db, host.toLowerCase())
      .where('actors.id', '=', blueskyHostingProfileIdOf(db, actorId))
      .executeTakeFirst()
  )

// Whether `actorId` may take `host` as its handle now: it is an eligible
// holder, and no other eligible holder's linked account claims it.
export const canHoldInstanceHandle = async (
  db: Db,
  { actorId, host }: { actorId: string; host: string }
): Promise<boolean> => {
  const normalized = host.toLowerCase()
  if (!(await isEligibleInstanceHandleHolder(db, { actorId, host }))) {
    return false
  }
  const other = await db
    .selectFrom('bluesky_accounts')
    .select('actorId')
    .where('instanceHandle', '=', normalized)
    .where('actorId', '!=', blueskyOwnerIdOf(db, actorId))
    .where(
      blueskyHostingProfileIdOf(db, sql.ref('bluesky_accounts.actorId')),
      'in',
      eligibleClaimHolderIds(db, normalized)
    )
    .executeTakeFirst()
  return !other
}

export const getBlueskyAccountByInstanceHandle = async (
  db: Db,
  { host }: { host: string }
): Promise<BlueskyAccount | null> => {
  const row = await db
    .selectFrom('bluesky_accounts')
    .selectAll()
    .where('instanceHandle', '=', host.toLowerCase())
    .where(
      blueskyHostingProfileIdOf(db, sql.ref('bluesky_accounts.actorId')),
      'in',
      eligibleClaimHolderIds(db, host.toLowerCase())
    )
    .executeTakeFirst()
  return row ? toAccount(row) : null
}

export const saveBlueskyAccount = async (
  db: Db,
  params: SaveBlueskyAccountParams
): Promise<'saved' | 'did_taken'> => {
  try {
    return await inTransaction(db, async (trx) => {
      // A profile merged with a hosted Bluesky identity holds that one only;
      // the service guards refuse a link first, this catches one bypassed. A
      // merge an interrupted delete left behind (no live repo, no hosted row)
      // is ended instead.
      if (params.authType !== 'hosted') {
        const merged = await trx
          .selectFrom('bluesky_profile_merges')
          .select('blueskyActorId')
          .where('apActorId', '=', params.actorId)
          .executeTakeFirst()
        if (
          merged &&
          !(await clearStaleHostedOwnership(trx, {
            apActorId: params.actorId
          }))
        ) {
          throw new Error(
            `${params.actorId} is merged with a hosted Bluesky account and cannot link another`
          )
        }
      }
      const actorId = await getBlueskyOwnerActorId(trx, {
        actorId: params.actorId
      })
      const holder = await trx
        .selectFrom('bluesky_accounts')
        .select('actorId')
        .where('did', '=', params.did)
        .executeTakeFirst()
      if (holder && holder.actorId !== actorId) return 'did_taken'

      const previous = await trx
        .selectFrom('bluesky_accounts')
        .select('did')
        .where('actorId', '=', actorId)
        .executeTakeFirst()
      const now = new Date()
      // Linking the same DID again refreshes the row and keeps its claim,
      // creation time and last sync; an error from the old session is gone.
      // Linking counts as opening Home: its Home sync runs again.
      if (previous?.did === params.did) {
        await trx
          .updateTable('bluesky_accounts')
          .set({
            ...params,
            actorId,
            syncError: null,
            homeOpenedAt: now,
            updatedAt: now
          })
          .where('actorId', '=', actorId)
          .execute()
        return 'saved' as const
      }
      if (previous) {
        await trx
          .deleteFrom('bluesky_sessions')
          .where('did', '=', previous.did)
          .execute()
        // Follow and interaction records in the old DID's repository.
        await trx
          .deleteFrom('bluesky_follows')
          .where('actorId', '=', actorId)
          .execute()
        await trx
          .deleteFrom('bluesky_interactions')
          .where('actorId', '=', actorId)
          .execute()
        await trx
          .deleteFrom('bluesky_accounts')
          .where('actorId', '=', actorId)
          .execute()
      }
      await trx
        .insertInto('bluesky_accounts')
        .values({
          ...params,
          actorId,
          homeOpenedAt: now,
          createdAt: now,
          updatedAt: now
        })
        .execute()
      return 'saved' as const
    })
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error
    // A concurrent insert won: another actor's link of the DID, or this
    // actor's own second submit of the same link.
    const winner = await db
      .selectFrom('bluesky_accounts')
      .select(['actorId', 'did'])
      .where('actorId', '=', blueskyOwnerIdOf(db, params.actorId))
      .executeTakeFirst()
    return winner?.did === params.did ? 'saved' : 'did_taken'
  }
}

export const updateBlueskyAccountIdentity = async (
  db: Db,
  {
    actorId,
    handle,
    pdsUrl,
    domainHandle
  }: { actorId: string; handle: string; pdsUrl: string; domainHandle: boolean }
): Promise<void> => {
  await db
    .updateTable('bluesky_accounts')
    .set({ handle, pdsUrl, domainHandle, updatedAt: new Date() })
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .execute()
}

export const updateBlueskyNotificationsSeenAt = async (
  db: Db,
  { actorId, seenAt }: { actorId: string; seenAt: number | null }
): Promise<void> => {
  await db
    .updateTable('bluesky_accounts')
    .set({
      notificationsSeenAt: seenAt === null ? null : new Date(seenAt)
    })
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .execute()
}

export const updateBlueskyCrosspostDefault = async (
  db: Db,
  {
    actorId,
    crosspostByDefault
  }: { actorId: string; crosspostByDefault: boolean }
): Promise<void> => {
  await db
    .updateTable('bluesky_accounts')
    .set({ crosspostByDefault, updatedAt: new Date() })
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .execute()
}

export const setBlueskyHomeOpenedAt = async (
  db: Db,
  {
    actorId,
    openedAt,
    ifBefore
  }: { actorId: string; openedAt: number; ifBefore: number }
): Promise<boolean> => {
  const result = await db
    .updateTable('bluesky_accounts')
    .set({ homeOpenedAt: new Date(openedAt) })
    .where('actorId', '=', blueskyOwnerIdOf(db, actorId))
    .where((eb) =>
      eb.or([
        eb('homeOpenedAt', 'is', null),
        eb('homeOpenedAt', '<', timestampValue(ifBefore))
      ])
    )
    .executeTakeFirst()
  return Number(result.numUpdatedRows ?? 0) > 0
}

export const setBlueskyInstanceHandle = async (
  db: Db,
  { actorId, host }: { actorId: string; host: string | null }
): Promise<boolean> => {
  const instanceHandle = host?.toLowerCase() ?? null
  try {
    return await inTransaction(db, async (trx) => {
      if (instanceHandle) {
        // A hosted account on this server already answers for the host,
        // unless its holder is no longer eligible: then the claim may take it.
        const hosted = await trx
          .selectFrom('pds_repos')
          .select('did')
          .where('handle', '=', instanceHandle)
          .where('status', '!=', 'deleted')
          .where(
            blueskyHostingProfileIdOf(trx, sql.ref('pds_repos.actorId')),
            'in',
            eligibleClaimHolderIds(trx, instanceHandle)
          )
          .executeTakeFirst()
        if (hosted) return false
        // So does a hosted account still being created with it, by the same
        // rule: only while its creator may still hold the domain.
        const pending = await trx
          .selectFrom('pds_pending_accounts')
          .select('did')
          .where('handle', '=', instanceHandle)
          .where('actorId', '!=', actorId)
          .where('actorId', 'in', eligibleClaimHolderIds(trx, instanceHandle))
          .executeTakeFirst()
        if (pending) return false
        // Free a claim its holder can no longer make.
        await trx
          .updateTable('bluesky_accounts')
          .set({ instanceHandle: null, updatedAt: new Date() })
          .where('instanceHandle', '=', instanceHandle)
          .where(
            blueskyHostingProfileIdOf(trx, sql.ref('bluesky_accounts.actorId')),
            'not in',
            eligibleClaimHolderIds(trx, instanceHandle)
          )
          .execute()
      }
      await trx
        .updateTable('bluesky_accounts')
        .set({ instanceHandle, updatedAt: new Date() })
        .where('actorId', '=', blueskyOwnerIdOf(trx, actorId))
        .execute()
      return true
    })
  } catch (error) {
    if (isUniqueConstraintError(error)) return false
    throw error
  }
}

// The viewer (owner.ts) of each account to sync: Home rows are written for
// the profile that sees them, never for a merged Bluesky owner. The owner's
// account and both actors' suspension and deletion state decide.
export const listBlueskyAccountsToSync = async (db: Db): Promise<string[]> => {
  const rows = await db
    .selectFrom('bluesky_accounts')
    .leftJoin(
      'bluesky_sessions',
      'bluesky_sessions.did',
      'bluesky_accounts.did'
    )
    .leftJoin('pds_repos', 'pds_repos.did', 'bluesky_accounts.did')
    .innerJoin('actors', 'actors.id', 'bluesky_accounts.actorId')
    .innerJoin('accounts', 'accounts.id', 'actors.accountId')
    .leftJoin(
      'bluesky_profile_merges',
      'bluesky_profile_merges.blueskyActorId',
      'bluesky_accounts.actorId'
    )
    .leftJoin(
      'actors as profile',
      'profile.id',
      'bluesky_profile_merges.apActorId'
    )
    .select((eb) =>
      eb.fn
        .coalesce(
          'bluesky_profile_merges.apActorId',
          'bluesky_accounts.actorId'
        )
        .as('viewerId')
    )
    // A hosted account (on this server's PDS) has no stored session; it is
    // synced only while turned on, so an off or taken-down one gets no job.
    .where((eb) =>
      eb.or([
        // A stored session belongs to a linked account. A hosted account's
        // `bluesky_sessions` row is a move-out in progress, not a session, so
        // it must not make a deactivated hosted account look syncable.
        eb.and([
          eb('bluesky_sessions.did', 'is not', null),
          eb('bluesky_accounts.authType', '!=', 'hosted')
        ]),
        eb.and([
          eb('bluesky_accounts.authType', '=', 'hosted'),
          eb('pds_repos.status', '=', 'active')
        ])
      ])
    )
    // An actor that may not act (isActorModerationBlocked,
    // isActorConfirmationPending, an unapproved account) or is being deleted
    // is not synced.
    .where('actors.suspendedAt', 'is', null)
    .where('actors.deletionStatus', 'is', null)
    // Nor is a merged owner whose profile is gone, suspended, being deleted
    // or on another account.
    .where((eb) =>
      eb.or([
        // Unmerged: a profile itself, never an account-owned Bluesky actor.
        eb.and([
          eb('bluesky_profile_merges.apActorId', 'is', null),
          eb.or([
            eb('actors.network', 'is', null),
            eb('actors.network', '!=', 'bluesky')
          ])
        ]),
        eb.and([
          eb('profile.accountId', '=', eb.ref('actors.accountId')),
          isLocalActorAt(eb, 'profile'),
          eb('profile.suspendedAt', 'is', null),
          eb('profile.deletionStatus', 'is', null)
        ])
      ])
    )
    .where('accounts.disabledAt', 'is', null)
    .where('accounts.approvedAt', 'is not', null)
    .where((eb) =>
      eb.or([
        eb('accounts.verificationCode', 'is', null),
        eb('accounts.verificationCode', '=', ''),
        eb('accounts.emailVerified', '=', true)
      ])
    )
    .orderBy('viewerId')
    .execute()
  return rows.map((row) => row.viewerId)
}

// With `hostedDid`, removes only that hosted account's row and ends the DID's
// ownership (ownership.ts) even when the row is already gone: a hosted
// account is being deleted, moved out or cleaned up as an orphan.
// With `did`, removes the row only while it is still that DID's and not a
// hosted one: a re-link that landed meanwhile is a fresh link and stays.
export const deleteBlueskyAccount = async (
  db: Db,
  {
    actorId: actingActorId,
    hostedDid,
    did
  }: { actorId: string; hostedDid?: string; did?: string }
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const actorId = await getBlueskyOwnerActorId(trx, {
      actorId: actingActorId
    })
    let query = trx
      .deleteFrom('bluesky_accounts')
      .where('actorId', '=', actorId)
    if (hostedDid !== undefined) {
      query = query
        .where('authType', '=', 'hosted')
        .where('did', '=', hostedDid)
    }
    if (did !== undefined) {
      query = query.where('did', '=', did).where('authType', '!=', 'hosted')
    }
    const deleted = await query.returning('did').executeTakeFirst()
    if (deleted) {
      await trx
        .deleteFrom('bluesky_sessions')
        .where('did', '=', deleted.did)
        .execute()
      await trx
        .deleteFrom('bluesky_follows')
        .where('actorId', '=', actorId)
        .execute()
      await trx
        .deleteFrom('bluesky_interactions')
        .where('actorId', '=', actorId)
        .execute()
    }
    // After the rows above: the owner was resolved through the merge row.
    if (hostedDid !== undefined) {
      await endHostedOwnership(trx, {
        did: hostedDid,
        apActorId: actingActorId
      })
    }
    return deleted !== undefined
  })

export const getBlueskySession = async (
  db: Db,
  { did }: { did: string }
): Promise<string | null> => {
  const row = await db
    .selectFrom('bluesky_sessions')
    .select('session')
    .where('did', '=', did)
    .executeTakeFirst()
  return row?.session ?? null
}

export const setBlueskySession = async (
  db: Db,
  {
    did,
    session,
    canEditPosts = false
  }: { did: string; session: string; canEditPosts?: boolean }
): Promise<void> => {
  const updatedAt = new Date()
  await db
    .insertInto('bluesky_sessions')
    .values({ did, session, canEditPosts, updatedAt })
    .onConflict((oc) =>
      oc.column('did').doUpdateSet({ session, canEditPosts, updatedAt })
    )
    .execute()
}

// Records whether the session may rewrite a post, only while the row still
// holds this very session: one rewritten since keeps what its own writer set.
export const markBlueskySessionCanEditPosts = async (
  db: Db,
  {
    did,
    session,
    canEditPosts = true
  }: { did: string; session: string; canEditPosts?: boolean }
): Promise<void> => {
  await db
    .updateTable('bluesky_sessions')
    .set({ canEditPosts })
    .where('did', '=', did)
    .where('session', '=', session)
    .where('canEditPosts', '=', !canEditPosts)
    .execute()
}

export const deleteBlueskySession = async (
  db: Db,
  { did }: { did: string }
): Promise<void> => {
  await db.deleteFrom('bluesky_sessions').where('did', '=', did).execute()
}

export const getBlueskyOAuthState = async (
  db: Db,
  { key, now = Date.now() }: { key: string; now?: number }
): Promise<string | null> => {
  const row = await db
    .selectFrom('bluesky_oauth_states')
    .select(['state', 'expiresAt'])
    .where('key', '=', key)
    .executeTakeFirst()
  if (!row) return null
  // Compared after parsing so SQLite's mixed timestamp storage cannot return
  // an expired state.
  return getCompatibleTime(row.expiresAt) > now ? row.state : null
}

export const setBlueskyOAuthState = async (
  db: Db,
  {
    key,
    state,
    expiresAt,
    now = Date.now()
  }: { key: string; state: string; expiresAt: number; now?: number }
): Promise<void> => {
  await db
    .deleteFrom('bluesky_oauth_states')
    .where('expiresAt', '<=', timestampValue(now))
    .execute()
  await db
    .insertInto('bluesky_oauth_states')
    .values({ key, state, expiresAt: new Date(expiresAt) })
    .onConflict((oc) =>
      oc.column('key').doUpdateSet({ state, expiresAt: new Date(expiresAt) })
    )
    .execute()
}

export const deleteBlueskyOAuthState = async (
  db: Db,
  { key }: { key: string }
): Promise<void> => {
  await db.deleteFrom('bluesky_oauth_states').where('key', '=', key).execute()
}

export const blueskyAccountQueries = {
  getBlueskyAccount,
  getBlueskyAccountByDid,
  getBlueskyAccountByInstanceHandle,
  isEligibleInstanceHandleHolder,
  canHoldInstanceHandle,
  saveBlueskyAccount,
  updateBlueskyAccountIdentity,
  updateBlueskyNotificationsSeenAt,
  updateBlueskyCrosspostDefault,
  setBlueskyHomeOpenedAt,
  setBlueskyInstanceHandle,
  listBlueskyAccountsToSync,
  deleteBlueskyAccount,
  getBlueskySession,
  setBlueskySession,
  markBlueskySessionCanEditPosts,
  deleteBlueskySession,
  getBlueskyOAuthState,
  setBlueskyOAuthState,
  deleteBlueskyOAuthState
}
