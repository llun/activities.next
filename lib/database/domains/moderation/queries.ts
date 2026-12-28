import { randomUUID } from 'node:crypto'

import { deleteSessionsWithTokenDetach } from '@/lib/database/domains/account/sessions'
import {
  blueskyHostingProfileIdOf,
  blueskyOwnerIdOf
} from '@/lib/database/domains/blueskyAccount/owner'
import {
  getAdminAccount,
  getAdminAccountRecords,
  getAdminAccounts,
  getSessionIpsForAccounts
} from '@/lib/database/domains/moderation/adminAccounts'
import type {
  ApplyModerationActionOutcome,
  ApplyModerationActionParams,
  ApproveAccountParams,
  CreateModerationActionParams,
  DeleteAccountWithoutProfilesParams,
  DeleteAllAccountSessionsParams,
  GetModerationStatesForActorsParams,
  ModerationAction,
  ModerationActionType,
  ModerationStates,
  RejectPendingAccountParams,
  SetAccountDisabledParams,
  SetActorSensitizedParams,
  SetActorSilencedParams,
  SetActorSuspendedParams,
  SetReportResolutionParams
} from '@/lib/database/domains/moderation/types'
import { revokeAccountOAuthTokens } from '@/lib/database/domains/oauth/queries'
import { deletePdsRepoData } from '@/lib/database/domains/pds/queries'
import {
  deleteActorSearchDocument,
  indexActorSearchDocument
} from '@/lib/database/domains/search/accounts'
import { type Db, inTransaction, isInTransaction } from '@/lib/database/kysely'
import {
  isLocalActor,
  isLocalActorAt
} from '@/lib/database/kysely/visibility/localActor'
import { appendPdsAccountStatusEvent } from '@/lib/services/pds/accountEvents'
import { deletePdsBlobFilesBestEffort } from '@/lib/services/pds/blobStorage'
import { BLUESKY_PROFILE_PREFIX, isBlueskyId } from '@/lib/utils/blueskyId'

export const setActorSuspended = async (
  db: Db,
  { actorId, suspended }: SetActorSuspendedParams
): Promise<void> => {
  if (suspended) {
    // The owner may not delete a suspended profile, so what they scheduled
    // before ends here, also while a worker is about to run it
    // (`startActorDeletion` claims only a scheduled one). An admin's own
    // deletion needs the suspension first, so it is never the one cleared.
    const { numUpdatedRows } = await db
      .updateTable('actors')
      .set({ deletionStatus: null, deletionScheduledAt: null })
      .where('id', '=', actorId)
      .where('suspendedAt', 'is', null)
      .where('deletionStatus', '=', 'scheduled')
      .executeTakeFirst()
    // Scheduling it took the profile out of search.
    if (numUpdatedRows > 0n) {
      await indexActorSearchDocument(db, { id: actorId })
    }
  }
  await db
    .updateTable('actors')
    .set({ suspendedAt: suspended ? new Date() : null })
    .where('id', '=', actorId)
    .execute()
}

export const setActorSilenced = async (
  db: Db,
  { actorId, silenced }: SetActorSilencedParams
): Promise<void> => {
  await db
    .updateTable('actors')
    .set({ silencedAt: silenced ? new Date() : null })
    .where('id', '=', actorId)
    .execute()
}

export const setActorSensitized = async (
  db: Db,
  { actorId, sensitized }: SetActorSensitizedParams
): Promise<void> => {
  await db
    .updateTable('actors')
    .set({ sensitizedAt: sensitized ? new Date() : null })
    .where('id', '=', actorId)
    .execute()
}

export const setAccountDisabled = async (
  db: Db,
  { accountId, disabled }: SetAccountDisabledParams
): Promise<void> => {
  await db
    .updateTable('accounts')
    .set({ disabledAt: disabled ? new Date() : null })
    .where('id', '=', accountId)
    .execute()
}

export const approveAccount = async (
  db: Db,
  { accountId }: ApproveAccountParams
): Promise<void> => {
  // Idempotent: only stamp when currently pending so a re-approval preserves
  // the original approval time.
  await db
    .updateTable('accounts')
    .set({ approvedAt: new Date() })
    .where('id', '=', accountId)
    .where('approvedAt', 'is', null)
    .execute()
}

const cleanupPdsBlobFiles = async (
  storageKeys: string[],
  accountId: string,
  reason = 'rejected_pending_account'
): Promise<void> => {
  if (storageKeys.length === 0) return
  await deletePdsBlobFilesBestEffort(storageKeys, {
    context: { accountId, reason }
  })
}

const rejectPendingAccountInTransaction = async (
  trx: Db,
  { accountId }: RejectPendingAccountParams
): Promise<{ rejected: boolean; pdsBlobStorageKeys: string[] }> => {
  const account = await trx
    .selectFrom('accounts')
    .select('approvedAt')
    .where('id', '=', accountId)
    .limit(1)
    .executeTakeFirst()
  // Reject is only valid for a never-approved (registration-pending)
  // account; an already approved one is left untouched.
  if (!account || account.approvedAt != null) {
    return { rejected: false, pdsBlobStorageKeys: [] }
  }
  return {
    rejected: true,
    pdsBlobStorageKeys: await deleteAccountRows(trx, accountId)
  }
}

// Removes the account with every profile it still has.
const deleteAccountRows = async (
  trx: Db,
  accountId: string
): Promise<string[]> => {
  const actors = await trx
    .selectFrom('actors')
    .select('id')
    .$narrowType<{ id: string }>()
    .where('accountId', '=', accountId)
    .execute()
  // A hosted Bluesky identity's actor row carries the account too (the new
  // ownership shape, blueskyAccount/owner.ts). It is a Bluesky actor others may
  // have cached posts of, so it is disowned, not deleted: its hosted account
  // goes with the profile, as deleting a profile deletes it.
  const actorIds = actors.map((actor) => actor.id)
  const profileIds = actorIds.filter((id) => !isBlueskyId(id))
  const ownedBlueskyIds = actorIds.filter((id) => isBlueskyId(id))
  for (const id of profileIds) {
    await deleteActorSearchDocument(trx, { id })
  }
  // `oauthAccessToken.sessionId` and `oauthRefreshToken.sessionId` are
  // foreign keys into `sessions.id` with no ON DELETE action, so a bare
  // delete throws on PostgreSQL (23503) for a session that minted OAuth
  // tokens. The helper detaches the tokens first, in this transaction.
  await deleteSessionsWithTokenDetach(trx, (eb) =>
    eb('accountId', '=', accountId)
  )
  // The account's OAuth grants reference `accounts.id` through `userId` with
  // no ON DELETE action either, so they must go before the account row or
  // PostgreSQL refuses that delete too. A never-approved sign-up has none in
  // practice, but the rejection must not depend on that.
  //
  // This runs BEFORE the actors are deleted: the helper's `referenceId` arm
  // is a subquery over `actors` for this account, so deleting the actors
  // first would leave a grant whose `userId` is null but whose actor is gone
  // behind.
  await revokeAccountOAuthTokens(trx, { accountId })
  // An OAuth client the account registered references `accounts.id` through
  // `userId` with no ON DELETE action. Detach it rather than delete it: the
  // client is an app registration other grants may still name.
  await trx
    .updateTable('oauthClient')
    .set({ userId: null })
    .where('userId', '=', accountId)
    .execute()

  const pdsBlobStorageKeys: string[] = []
  // A never-approved account never federated, so its handles carry no
  // history a remote server could still point at: the rows go with the
  // actors and the usernames become free again. (Unlike deleteActorData,
  // which RETIRES an approved actor's rows so a federated id path is never
  // reissued.)
  if (actorIds.length > 0) {
    const pdsRepos = await trx
      .selectFrom('pds_repos')
      .select('did')
      .where('actorId', 'in', actorIds)
      .execute()
    for (const pdsRepo of pdsRepos) {
      const { blobStorageKeys } = await deletePdsRepoData(trx, {
        did: pdsRepo.did
      })
      pdsBlobStorageKeys.push(...blobStorageKeys)
    }
    if (pdsRepos.length > 0) {
      // A move-out's stored session is keyed by the repo's DID.
      await trx
        .deleteFrom('bluesky_sessions')
        .where(
          'did',
          'in',
          pdsRepos.map((repo) => repo.did)
        )
        .execute()
    }
    // A hosted account still being created for one of the profiles.
    await trx
      .deleteFrom('pds_pending_accounts')
      .where('actorId', 'in', actorIds)
      .execute()

    await trx
      .deleteFrom('bluesky_sessions')
      .where(
        'did',
        'in',
        trx
          .selectFrom('bluesky_accounts')
          .select('did')
          .where('actorId', 'in', actorIds)
      )
      .execute()
    for (const table of [
      'bluesky_accounts',
      'bluesky_follows',
      'bluesky_interactions'
    ] as const) {
      await trx.deleteFrom(table).where('actorId', 'in', actorIds).execute()
    }
    await trx
      .deleteFrom('bluesky_profile_merges')
      .where((eb) =>
        eb.or([
          eb('apActorId', 'in', actorIds),
          eb('blueskyActorId', 'in', actorIds)
        ])
      )
      .execute()
    if (ownedBlueskyIds.length > 0) {
      await trx
        .updateTable('actors')
        .set({ accountId: null })
        .where('id', 'in', ownedBlueskyIds)
        .execute()
    }
    if (profileIds.length > 0) {
      await trx
        .deleteFrom('actor_handles')
        .where('actorId', 'in', profileIds)
        .execute()
      await trx.deleteFrom('actors').where('id', 'in', profileIds).execute()
    }
  }
  await trx
    .deleteFrom('account_providers')
    .where('accountId', '=', accountId)
    .execute()
  // Export rows reference the account; the files they point at expire with
  // the account's other storage (an unapproved account has none).
  await trx
    .deleteFrom('account_archives')
    .where('accountId', '=', accountId)
    .execute()
  await trx.deleteFrom('accounts').where('id', '=', accountId).execute()
  return pdsBlobStorageKeys
}

export const deleteAccountWithoutProfiles = async (
  db: Db,
  { accountId }: DeleteAccountWithoutProfilesParams
): Promise<boolean> => {
  const storageKeys = await inTransaction(db, async (trx) => {
    const profile = await trx
      .selectFrom('actors')
      .select('id')
      .where('accountId', '=', accountId)
      .where(isLocalActor)
      .limit(1)
      .executeTakeFirst()
    return profile ? null : deleteAccountRows(trx, accountId)
  })
  if (!storageKeys) return false
  await cleanupPdsBlobFiles(storageKeys, accountId, 'deleted_account')
  return true
}

export const rejectPendingAccount = async (
  db: Db,
  params: RejectPendingAccountParams
): Promise<boolean> => {
  const result = await inTransaction(db, (trx) =>
    rejectPendingAccountInTransaction(trx, params)
  )
  if (!isInTransaction(db) && result.rejected) {
    await cleanupPdsBlobFiles(result.pdsBlobStorageKeys, params.accountId)
  }
  return result.rejected
}

export const getModerationStatesForActors = async (
  db: Db,
  { actorIds }: GetModerationStatesForActorsParams
): Promise<Map<string, ModerationStates>> => {
  const states = new Map<string, ModerationStates>()
  const uniqueIds = [...new Set(actorIds)]
  if (uniqueIds.length === 0) return states

  const actorRows = await db
    .selectFrom('actors')
    .select(['id', 'network', 'suspendedAt', 'silencedAt', 'sensitizedAt'])
    .$narrowType<{ id: string }>()
    .where('id', 'in', uniqueIds)
    .execute()
  // A Bluesky actor whose DID a local profile holds also carries that
  // profile's suspension and silence, field by field (the actor's own
  // first), so suspending the profile hides both halves whatever milder state
  // the actor has. The profile is the DID's `bluesky_accounts` owner resolved
  // to its hosting profile (blueskyAccount/owner.ts), the link
  // getBlueskyPostPairs groups by: an outside link's profile, a hosted
  // account still owned by its profile, or the profile a valid merge row
  // joins to the Bluesky owner. An owner with no valid merge resolves to
  // itself, not a local profile, and inherits nothing (a split ends it). A
  // purged profile leaves its suspension and silence on the actor
  // (actor/deletion.ts). The sensitive flag is not inherited: nothing reads
  // it for a Bluesky post. Blocks and mutes stay per network.
  const didOf = new Map(
    actorRows
      .filter(
        (row) =>
          row.network === 'bluesky' && row.id.startsWith(BLUESKY_PROFILE_PREFIX)
      )
      .map((row) => [row.id.slice(BLUESKY_PROFILE_PREFIX.length), row.id])
  )
  const profileStates = new Map(
    didOf.size > 0
      ? (
          await db
            .selectFrom('bluesky_accounts')
            .innerJoin('actors as profile', (join) =>
              join.on((eb) =>
                eb(
                  'profile.id',
                  '=',
                  blueskyHostingProfileIdOf(
                    db,
                    eb.ref('bluesky_accounts.actorId')
                  )
                )
              )
            )
            .select([
              'bluesky_accounts.did',
              'profile.suspendedAt',
              'profile.silencedAt'
            ])
            .where('bluesky_accounts.did', 'in', [...didOf.keys()])
            .where('profile.accountId', 'is not', null)
            .where((eb) => isLocalActorAt(eb, 'profile'))
            .execute()
        ).map((row) => [didOf.get(row.did) as string, row])
      : []
  )
  const rows = actorRows.map((row) => {
    const profile = profileStates.get(row.id)
    return profile
      ? {
          id: row.id,
          suspendedAt: row.suspendedAt ?? profile.suspendedAt,
          silencedAt: row.silencedAt ?? profile.silencedAt,
          sensitizedAt: row.sensitizedAt
        }
      : row
  })

  for (const row of rows) {
    const suspendedAt = row.suspendedAt ?? null
    const silencedAt = row.silencedAt ?? null
    const sensitizedAt = row.sensitizedAt ?? null
    // Only moderated actors get a map entry, so a missing entry unambiguously
    // means "not moderated" for callers (the timeline filter, inbox drops).
    if (suspendedAt === null && silencedAt === null && sensitizedAt === null) {
      continue
    }
    states.set(row.id, { suspendedAt, silencedAt, sensitizedAt })
  }
  return states
}

export const createModerationAction = async (
  db: Db,
  {
    targetActorId,
    moderatorAccountId,
    moderatorActorId = null,
    action,
    reportId = null,
    text = ''
  }: CreateModerationActionParams
): Promise<ModerationAction> => {
  const currentTime = new Date()
  const row = {
    id: randomUUID(),
    targetActorId,
    moderatorAccountId,
    moderatorActorId,
    action,
    reportId,
    text,
    createdAt: currentTime
  }
  await db.insertInto('moderation_actions').values(row).execute()
  return {
    ...row,
    moderatorActorId: moderatorActorId ?? null,
    reportId: reportId ?? null,
    createdAt: currentTime.getTime()
  }
}

const SANCTIONS: ModerationActionType[] = [
  'disable',
  'sensitive',
  'silence',
  'suspend'
]

export const getLatestSanctionAt = async (
  db: Db,
  { accountId }: { accountId: string }
): Promise<number | null> => {
  const [action, upheld] = await Promise.all([
    db
      .selectFrom('moderation_actions')
      .select('createdAt')
      .where('targetActorId', 'in', (eb) =>
        eb.selectFrom('actors').select('id').where('accountId', '=', accountId)
      )
      .where('action', 'in', SANCTIONS)
      .orderBy('createdAt', 'desc')
      .limit(1)
      .executeTakeFirst(),
    // A post a moderator decided to keep back.
    db
      .selectFrom('held_posts')
      .select('decidedAt')
      .where('actorId', 'in', (eb) =>
        eb.selectFrom('actors').select('id').where('accountId', '=', accountId)
      )
      // Also while the author's appeal is not decided.
      .where('state', 'in', ['upheld', 'held'])
      .where('decidedAt', 'is not', null)
      .orderBy('decidedAt', 'desc')
      .limit(1)
      .executeTakeFirst()
  ])
  return Math.max(action?.createdAt ?? 0, upheld?.decidedAt ?? 0) || null
}

export const deleteAllAccountSessions = async (
  db: Db,
  { accountId }: DeleteAllAccountSessionsParams
): Promise<void> => {
  // `oauthAccessToken.sessionId` and `oauthRefreshToken.sessionId` are foreign
  // keys into `sessions.id` with no ON DELETE action, so a bare delete throws
  // on PostgreSQL (23503) for a session that minted OAuth tokens. The helper
  // detaches the tokens first, in the caller's transaction when there is one.
  await deleteSessionsWithTokenDetach(db, (eb) =>
    eb('accountId', '=', accountId)
  )
}

export const setReportResolution = async (
  db: Db,
  { reportId, resolved, actionTakenByActorId = null }: SetReportResolutionParams
): Promise<boolean> => {
  const result = await db
    .updateTable('reports')
    .set(
      resolved
        ? {
            actionTaken: true,
            actionTakenAt: new Date(),
            actionTakenByActorId,
            updatedAt: new Date()
          }
        : {
            actionTaken: false,
            actionTakenAt: null,
            actionTakenByActorId: null,
            updatedAt: new Date()
          }
    )
    .where('id', '=', reportId)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

/**
 * Whether the actor is still blocked after one moderation flag was cleared:
 * a suspended actor or a disabled account. Used to decide whether clearing
 * suspend or disable should announce the hosted repo as active again.
 */
// Account-level actions reach every profile of the account, so each one's
// hosted repo hears about it.
const listAccountActorIds = async (trx: Db, accountId: string) =>
  (
    await trx
      .selectFrom('actors')
      .select('id')
      .where('accountId', '=', accountId)
      .execute()
  ).flatMap((row) => (row.id ? [row.id] : []))

// The repos these actors or their owners hold (blueskyAccount/owner.ts): a
// merged profile reaches its Bluesky actor's repo, and one still on the
// profile itself.
const ownedPdsRepoDids = (trx: Db, actorIds: string[]) =>
  trx
    .selectFrom('pds_repos')
    .select('did')
    .where('actorId', 'in', [
      ...actorIds,
      ...actorIds.map((id) => blueskyOwnerIdOf(trx, id))
    ])

// Ends the Bluesky app and OAuth sessions of these actors' hosted repos, and
// their pending OAuth requests; their app passwords stay for when the block is
// lifted.
const deletePdsSessionsForActors = async (trx: Db, actorIds: string[]) => {
  if (actorIds.length === 0) return
  await trx
    .deleteFrom('pds_sessions')
    .where('did', 'in', ownedPdsRepoDids(trx, actorIds))
    .execute()
  // Approvals first: a code exchange takes that row's lock before it adds a
  // session (createApprovedPdsOAuthSession), so none lands after this.
  await trx
    .deleteFrom('pds_oauth_authorized_clients')
    .where('did', 'in', ownedPdsRepoDids(trx, actorIds))
    .execute()
  await trx
    .deleteFrom('pds_oauth_sessions')
    .where('did', 'in', ownedPdsRepoDids(trx, actorIds))
    .execute()
  await trx
    .deleteFrom('pds_oauth_requests')
    .where('did', 'in', ownedPdsRepoDids(trx, actorIds))
    .execute()
}

// An account-level action lists every actor of the account, a merged profile
// and its Bluesky actor both, so each repo hears it once, by DID.
const listAccountPdsRepoDids = async (trx: Db, actorIds: string[]) =>
  actorIds.length === 0
    ? []
    : (await ownedPdsRepoDids(trx, actorIds).distinct().execute()).map(
        (row) => row.did
      )

/**
 * Applies a moderation action and everything that must land with it — the
 * actor/account state change, the session wipe for suspend/disable, the
 * `moderation_actions` audit row and the linked report's resolution — in one
 * transaction. A failure at any step rolls the whole action back, so an admin
 * never sees a 500 with the flag already committed and the audit trail missing.
 *
 * The caller runs side effects that cannot be transactional (deleting an
 * account's export files) after this resolves.
 */
export const applyModerationAction = async (
  db: Db,
  {
    targetActorId,
    accountId = null,
    action,
    moderatorAccountId,
    moderatorActorId = null,
    reportId = null,
    text = ''
  }: ApplyModerationActionParams
): Promise<ApplyModerationActionOutcome> => {
  let pdsBlobStorageKeys: string[] = []

  const outcome = await inTransaction(db, async (trx) => {
    switch (action) {
      case 'suspend':
        await setActorSuspended(trx, {
          actorId: targetActorId,
          suspended: true
        })
        if (accountId) {
          await deleteAllAccountSessions(trx, { accountId })
        }
        await deletePdsSessionsForActors(trx, [targetActorId])
        await appendPdsAccountStatusEvent(trx, {
          actorId: targetActorId,
          active: false,
          status: 'takendown'
        })
        break
      case 'unsuspend':
        await setActorSuspended(trx, {
          actorId: targetActorId,
          suspended: false
        })
        await appendPdsAccountStatusEvent(trx, {
          actorId: targetActorId,
          active: true,
          requireEffectiveActive: true
        })
        break
      case 'silence':
        await setActorSilenced(trx, { actorId: targetActorId, silenced: true })
        break
      case 'unsilence':
        await setActorSilenced(trx, { actorId: targetActorId, silenced: false })
        break
      case 'sensitive':
        await setActorSensitized(trx, {
          actorId: targetActorId,
          sensitized: true
        })
        break
      case 'unsensitive':
        await setActorSensitized(trx, {
          actorId: targetActorId,
          sensitized: false
        })
        break
      case 'disable': {
        await setAccountDisabled(trx, { accountId: accountId!, disabled: true })
        await deleteAllAccountSessions(trx, { accountId: accountId! })
        const disabledActorIds = await listAccountActorIds(trx, accountId!)
        await deletePdsSessionsForActors(trx, disabledActorIds)
        for (const did of await listAccountPdsRepoDids(trx, disabledActorIds)) {
          await appendPdsAccountStatusEvent(trx, {
            did,
            active: false,
            status: 'takendown'
          })
        }
        break
      }
      case 'enable':
        await setAccountDisabled(trx, {
          accountId: accountId!,
          disabled: false
        })
        for (const did of await listAccountPdsRepoDids(
          trx,
          await listAccountActorIds(trx, accountId!)
        )) {
          await appendPdsAccountStatusEvent(trx, {
            did,
            active: true,
            requireEffectiveActive: true
          })
        }
        break
      case 'approve':
        await approveAccount(trx, { accountId: accountId! })
        break
      case 'reject': {
        const result = await rejectPendingAccountInTransaction(trx, {
          accountId: accountId!
        })
        // An already-approved account is left untouched, and no audit row or
        // report resolution is written for an action that did not apply.
        if (!result.rejected) return { applied: false }
        pdsBlobStorageKeys = result.pdsBlobStorageKeys
        break
      }
      case 'none':
        break
    }

    await createModerationAction(trx, {
      targetActorId,
      moderatorAccountId,
      moderatorActorId,
      action,
      reportId,
      text
    })

    if (reportId) {
      await setReportResolution(trx, {
        reportId,
        resolved: true,
        actionTakenByActorId: moderatorActorId
      })
    }

    return { applied: true }
  })

  if (!isInTransaction(db) && outcome.applied && accountId) {
    await cleanupPdsBlobFiles(pdsBlobStorageKeys, accountId)
  }

  return outcome
}

// The facade getSQLDatabase binds with bindDb().
export const moderationQueries = {
  setActorSuspended,
  setActorSilenced,
  setActorSensitized,
  setAccountDisabled,
  approveAccount,
  rejectPendingAccount,
  deleteAccountWithoutProfiles,
  getModerationStatesForActors,
  createModerationAction,
  getLatestSanctionAt,
  deleteAllAccountSessions,
  applyModerationAction,
  setReportResolution,
  getAdminAccounts,
  getAdminAccount,
  getAdminAccountRecords,
  getSessionIpsForAccounts
}
