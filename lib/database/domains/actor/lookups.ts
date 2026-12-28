// Reading actors: by id, e-mail, username or publicId, their settings and
// notification policy, and their deletion state.
import { sql } from 'kysely'

import {
  getActorCounters,
  getActorCountersByActorId
} from '@/lib/database/domains/actor/counters'
import {
  type ActorCounters,
  EMPTY_ACTOR_COUNTERS,
  asSQLActor,
  getActor,
  getSqlActorLastStatusAtTime
} from '@/lib/database/domains/actor/rows'
import type {
  GetActorFromEmailParams,
  GetActorFromIdParams,
  GetActorFromUsernameParams,
  GetActorIdByPublicIdParams,
  GetActorIdsByPublicIdsParams,
  GetActorPublicIdsParams,
  GetActorSettingsParams,
  GetActorsFromIdsParams,
  GetActorsScheduledForDeletionParams,
  GetLocalAccountActorIdsParams,
  IsCurrentActorFollowingParams
} from '@/lib/database/domains/actor/types'
import { getActorIdFromHandle } from '@/lib/database/domains/actorHandle/queries'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { timestampValue } from '@/lib/database/kysely/dialect'
import { chunkArray, getWhereInBatchSize } from '@/lib/database/kysely/inList'
import {
  findActorRowByUsernameExact,
  findActorRowByUsernameFolded
} from '@/lib/database/kysely/usernameMatch'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import {
  resolveIdsByPublicIds,
  resolvePublicIdsByIds
} from '@/lib/database/utils/publicIdLookup'
import {
  DEFAULT_NOTIFICATION_POLICY,
  type NotificationPolicy
} from '@/lib/types/database/operations'
import type {
  ActorSettings,
  SQLAccount,
  SQLActor
} from '@/lib/types/database/rows'
import type { Actor } from '@/lib/types/domain/actor'
import { toPublicIdLookupKey } from '@/lib/utils/publicId'

const selectActor = (db: Db) =>
  db.selectFrom('actors').selectAll('actors').$narrowType<{ id: string }>()

// An actor without an account (accountId NULL) matches no account row.
const selectAccount = async (db: Db, accountId: string | null) =>
  accountId
    ? db
        .selectFrom('accounts')
        .selectAll()
        .where('id', '=', accountId)
        .limit(1)
        .executeTakeFirst()
    : undefined

const toActor = (
  sqlActor: SQLActor,
  counters: ActorCounters,
  sqlAccount?: object
) =>
  getActor(
    sqlActor,
    counters.followingCount,
    counters.followersCount,
    counters.statusCount,
    getSqlActorLastStatusAtTime(sqlActor),
    sqlAccount as SQLAccount | undefined
  )

// The account and the counters of a found actor, read in one transaction.
const toActorWithAccount = async (db: Db, sqlActor: SQLActor) => {
  const [account, counters] = await inTransaction(db, (trx) =>
    Promise.all([
      selectAccount(trx, sqlActor.accountId),
      getActorCounters(trx, sqlActor.id)
    ])
  )
  return toActor(sqlActor, counters, account)
}

export const getActorFromId = async (
  db: Db,
  { id }: GetActorFromIdParams
): Promise<Actor | null> => {
  const row = await selectActor(db)
    .where('id', '=', id)
    .limit(1)
    .executeTakeFirst()
  if (!row) return null
  const sqlActor = asSQLActor(row)

  if (!sqlActor.accountId) {
    return toActor(sqlActor, await getActorCounters(db, sqlActor.id))
  }
  return toActorWithAccount(db, sqlActor)
}

export const getActorFromEmail = async (
  db: Db,
  { email }: GetActorFromEmailParams
): Promise<Actor | null> => {
  const row = await selectActor(db)
    .leftJoin('accounts', 'actors.accountId', 'accounts.id')
    .where('accounts.email', '=', email)
    // The account's local profiles only, never an account-owned Bluesky actor,
    // and the same one on every backend: the first created, as
    // getActorsForAccount orders them.
    .where(isLocalActor)
    .orderBy('actors.createdAt', 'asc')
    .orderBy('actors.id', 'asc')
    .limit(1)
    .executeTakeFirst()
  if (!row) return null
  return toActorWithAccount(db, asSQLActor(row))
}

export const getActorFromUsername = async (
  db: Db,
  { username, domain }: GetActorFromUsernameParams
): Promise<Actor | null> => {
  // Case-insensitive: a handle reaches this from a URL path, a mention, a
  // WebFinger resource and a search box, and none of them control casing.
  // See findActorRowByUsername for why the exact match is still tried first.
  const exactRow = await findActorRowByUsernameExact(db, { username, domain })
  if (exactRow) return toActorWithAccount(db, asSQLActor(exactRow))
  // Ledger arm, before the folded actors arm: every ledger row for the
  // folded handle names the actor the handle belongs to (the folded unique
  // index allows one row per handle, so a lookup is never ambiguous). A
  // REPLACED row resolves a renamed actor through the handle it gave up; a
  // CURRENT row answers a casing miss with its holder, so `ALICE` resolves
  // to the ledger's holder `alice`, never to a folded twin `Alice` — the
  // reservation says who the handle is, and it wins over any live twin.
  // A deleted actor's rows are retired by its deletion, so the load below
  // turns them into null: a deleted handle resolves to a gone actor and
  // stays null, never the twin. Domains fold at read.
  const ledgerActorId = await getActorIdFromHandle(db, {
    username,
    domain
  })
  if (ledgerActorId) return getActorFromId(db, { id: ledgerActorId })
  const foldedRow = await findActorRowByUsernameFolded(db, { username, domain })
  return foldedRow ? toActorWithAccount(db, asSQLActor(foldedRow)) : null
}

// Which of the ids are local actors owned by an account (never the headless
// federation signer, never a Bluesky row): one id-only query per batch, so a
// long remote list costs a few round trips, not one lookup per id.
export const getLocalAccountActorIds = async (
  db: Db,
  { ids }: GetLocalAccountActorIdsParams
): Promise<string[]> => {
  const unique = [...new Set(ids)]
  const found: string[] = []
  for (const chunk of chunkArray(unique, getWhereInBatchSize(db))) {
    const rows = await db
      .selectFrom('actors')
      .select('id')
      .where('id', 'in', chunk)
      .where('accountId', 'is not', null)
      .where(isLocalActor)
      .execute()
    for (const row of rows) if (row.id) found.push(row.id)
  }
  return found
}

export const getActorsFromIds = async (
  db: Db,
  { ids }: GetActorsFromIdsParams
): Promise<Actor[]> => {
  const actorIds = [...new Set(ids)]
  if (actorIds.length === 0) return []

  const rows = await selectActor(db).where('id', 'in', actorIds).execute()
  const actorById = new Map(rows.map((row) => [row.id, asSQLActor(row)]))
  const accountIds = [
    ...new Set(
      rows
        .map((row) => row.accountId)
        .filter((accountId): accountId is string => Boolean(accountId))
    )
  ]
  const [accounts, countersByActorId] = await Promise.all([
    accountIds.length > 0
      ? db
          .selectFrom('accounts')
          .selectAll()
          .where('id', 'in', accountIds)
          .execute()
      : [],
    getActorCountersByActorId(db, actorIds)
  ])
  const accountById = new Map(accounts.map((account) => [account.id, account]))

  return actorIds.flatMap((actorId) => {
    const sqlActor = actorById.get(actorId)
    if (!sqlActor) return []
    return [
      toActor(
        sqlActor,
        countersByActorId.get(actorId) ?? EMPTY_ACTOR_COUNTERS,
        sqlActor.accountId ? accountById.get(sqlActor.accountId) : undefined
      )
    ]
  })
}

/**
 * The stored actors for many `username@domain` handles in one query, keyed by
 * the handle as asked (`${username}@${domain}`), for a page of rows that each
 * name a handle (a link card's fediverse:creator). Matches as
 * `findActorRowByUsername` does, without its per-handle round trips: an exact
 * username wins, else a case-insensitive one (the oldest row first); domains
 * match exactly. The renamed-handle ledger is not read: a handle that is no
 * longer anyone's current one resolves to nothing.
 */
export const getActorsFromHandles = async (
  db: Db,
  handles: readonly { username: string; domain: string }[]
): Promise<Map<string, Actor>> => {
  const result = new Map<string, Actor>()
  if (handles.length === 0) return result

  const domains = [...new Set(handles.map((handle) => handle.domain))]
  const usernames = [...new Set(handles.map((handle) => handle.username))]
  const foldedUsernames = [
    ...new Set(usernames.map((username) => username.toLowerCase()))
  ]
  const rows = await db
    .selectFrom('actors')
    .select(['id', 'username', 'domain', 'createdAt'])
    .where('domain', 'in', domains)
    .where((eb) =>
      eb.or([
        eb('username', 'in', usernames),
        eb(sql`lower(${sql.ref('username')})`, 'in', foldedUsernames)
      ])
    )
    .orderBy('createdAt', 'asc')
    .orderBy('id', 'asc')
    .execute()

  const idByHandle = new Map<string, string>()
  for (const { username, domain } of handles) {
    const sameDomain = rows.filter((row) => row.domain === domain)
    const match =
      sameDomain.find((row) => row.username === username) ??
      sameDomain.find(
        (row) => row.username?.toLowerCase() === username.toLowerCase()
      )
    if (match?.id) idByHandle.set(`${username}@${domain}`, match.id)
  }
  if (idByHandle.size === 0) return result

  const actors = await getActorsFromIds(db, { ids: [...idByHandle.values()] })
  const actorById = new Map(actors.map((actor) => [actor.id, actor]))
  for (const [handle, id] of idByHandle) {
    const actor = actorById.get(id)
    if (actor) result.set(handle, actor)
  }
  return result
}

// The lookup parameter is normalized here, at the single choke point every
// resolution site goes through, rather than in each caller — see
// toPublicIdLookupKey.
export const getActorIdByPublicId = async (
  db: Db,
  { publicId }: GetActorIdByPublicIdParams
): Promise<string | null> => {
  const row = await db
    .selectFrom('actors')
    .select('id')
    .where('publicId', '=', toPublicIdLookupKey(publicId))
    .limit(1)
    .executeTakeFirst()
  return row?.id ?? null
}

// Batch counterpart of getActorIdByPublicId, so a request carrying an array
// of ids costs one query instead of one per id. The returned map is keyed by
// the publicIds as REQUESTED, so callers can zip it back against their input.
export const getActorIdsByPublicIds = (
  db: Db,
  { publicIds }: GetActorIdsByPublicIdsParams
): Promise<Map<string, string>> =>
  resolveIdsByPublicIds({
    publicIds,
    batchSize: getWhereInBatchSize(db),
    selectChunk: (lookupKeys) =>
      db
        .selectFrom('actors')
        .select(['id', 'publicId'])
        .where('publicId', 'in', lookupKeys)
        .$narrowType<{ id: string; publicId: string }>()
        .execute()
  })

export const getActorPublicIds = (
  db: Db,
  { actorIds }: GetActorPublicIdsParams
): Promise<Map<string, string>> =>
  resolvePublicIdsByIds({
    ids: actorIds,
    batchSize: getWhereInBatchSize(db),
    selectChunk: (ids) =>
      db
        .selectFrom('actors')
        .select(['id', 'publicId'])
        .where('id', 'in', ids)
        .where('publicId', 'is not', null)
        .$narrowType<{ id: string; publicId: string }>()
        .execute()
  })

export const isCurrentActorFollowing = async (
  db: Db,
  { currentActorId, followingActorId }: IsCurrentActorFollowingParams
): Promise<boolean> => {
  const result = await db
    .selectFrom('follows')
    .select((eb) => eb.fn.count('id').as('count'))
    .where('actorId', '=', currentActorId)
    .where('targetActorId', '=', followingActorId)
    .where('status', '=', 'Accepted')
    .executeTakeFirst()
  return Number(result?.count ?? 0) > 0
}

export const getActorSettings = async (
  db: Db,
  { actorId }: GetActorSettingsParams
): Promise<ActorSettings | undefined> => {
  const row = await db
    .selectFrom('actors')
    .select('settings')
    .where('id', '=', actorId)
    .limit(1)
    .executeTakeFirst()
  if (!row) return undefined
  return getCompatibleJSON(row.settings as string | ActorSettings)
}

// Mastodon defaults for every key the actor has not set.
export const getNotificationPolicy = async (
  db: Db,
  { actorId }: GetActorSettingsParams
): Promise<NotificationPolicy> => {
  const settings = await getActorSettings(db, { actorId })
  return {
    ...DEFAULT_NOTIFICATION_POLICY,
    ...(settings?.notificationPolicy ?? {})
  }
}

export const getActorDeletionStatus = async (
  db: Db,
  { id }: GetActorFromIdParams
): Promise<
  { status: string | null; scheduledAt: number | null } | undefined
> => {
  const row = await db
    .selectFrom('actors')
    .select(['deletionStatus', 'deletionScheduledAt'])
    .where('id', '=', id)
    .limit(1)
    .executeTakeFirst()
  if (!row) return undefined
  return {
    status: row.deletionStatus ?? null,
    scheduledAt: row.deletionScheduledAt
  }
}

// The deletions to run: scheduled ones that came due, and ones whose worker
// stopped half-way and whose claim ran out (see startActorDeletion).
export const getActorsScheduledForDeletion = async (
  db: Db,
  { beforeDate }: GetActorsScheduledForDeletionParams
): Promise<Actor[]> => {
  const rows = await db
    .selectFrom('actors')
    .select('id')
    .$narrowType<{ id: string }>()
    .where((eb) =>
      eb.or([
        eb.and([
          eb('deletionStatus', 'in', ['scheduled', 'deleting']),
          eb('deletionScheduledAt', '<=', timestampValue(beforeDate)),
          // deleteActorJob holds a schedule while the actor is suspended.
          eb.or([
            eb('deletionStatus', '=', 'deleting'),
            eb('suspendedAt', 'is', null)
          ])
        ]),
        eb.and([
          eb('deletionStatus', '=', 'deleting'),
          eb('deletionScheduledAt', 'is', null)
        ])
      ])
    )
    .execute()

  const results: Actor[] = []
  for (const row of rows) {
    const actor = await getActorFromId(db, { id: row.id })
    if (actor) results.push(actor)
  }
  return results
}
