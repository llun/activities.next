// Writing actors: creation, profile and settings updates, removal of the row,
// and the deletion state. Every write that changes what account search shows
// re-indexes the actor's search document in the same transaction.
import { type Expression, type SqlBool, expressionBuilder, sql } from 'kysely'

import {
  getActorFromId,
  getNotificationPolicy
} from '@/lib/database/domains/actor/lookups'
import {
  asSQLActor,
  getConfiguredActorDomain
} from '@/lib/database/domains/actor/rows'
import type {
  CancelActorDeletionParams,
  ClaimActorMoveParams,
  ClearActorMoveParams,
  CreateActorParams,
  DeleteActorParams,
  MarkActorMoveQueuedParams,
  MarkActorMoveVerifiedParams,
  MarkActorProfileFieldsVerifiedParams,
  OwnedActorDeletionResult,
  ReleaseActorDeletionParams,
  ScheduleActorDeletionParams,
  ScheduleOwnedActorDeletionParams,
  SetActorFollowersSyncBackoffParams,
  StartActorDeletionParams,
  UpdateActorAliasesParams,
  UpdateActorAliasesResult,
  UpdateActorParams,
  UpdateRemoteActorHandleParams
} from '@/lib/database/domains/actor/types'
import { getActorIdFromHandle } from '@/lib/database/domains/actorHandle/queries'
import {
  deleteActorSearchDocument,
  indexActorSearchDocument
} from '@/lib/database/domains/search/accounts'
import {
  notifyActorIndexed,
  notifyActorUnindexed
} from '@/lib/database/domains/search/semanticHooks'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { DB } from '@/lib/database/kysely/db'
import { forUpdate, timestampValue } from '@/lib/database/kysely/dialect'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import type { PdsAccountEventStatus } from '@/lib/services/pds/accountEvents'
import type {
  NotificationPolicy,
  UpdateNotificationPolicyParams
} from '@/lib/types/database/operations'
import type { ActorSettings } from '@/lib/types/database/rows'
import type { Actor } from '@/lib/types/domain/actor'
import { actorIdsMatch } from '@/lib/utils/activitypub'
import { carryOverFieldVerification } from '@/lib/utils/profileFieldVerification'
import { generatePublicId } from '@/lib/utils/publicId'
import { getEmojiTags } from '@/lib/utils/text/getEmojiTags'

type EmojiTag = { type: 'emoji'; name: string; value: string }

// The enabled custom emojis named in `text`, as actor tags.
const resolveLocalEmojiTags = async (
  db: Db,
  text: string
): Promise<EmojiTag[]> => {
  if (!text) return []
  const rows = await db
    .selectFrom('customEmojis')
    .select(['shortcode', 'url'])
    .where('disabled', '=', false)
    .execute()
  return getEmojiTags(text, rows).map((tag) => ({
    type: 'emoji' as const,
    name: tag.name,
    value: tag.value
  }))
}

const isConfiguredDomain = (domain: string) =>
  domain.toLowerCase() === getConfiguredActorDomain().toLowerCase()

const getFieldsText = (fields: { name: string; value: string }[]) =>
  fields.map((field) => `${field.name} ${field.value}`).join(' ')

export const createActor = async (
  db: Db,
  {
    actorId,
    type = 'Person',
    username,
    domain,
    name,
    summary,
    iconUrl,
    headerImageUrl,
    manuallyApprovesFollowers,
    discoverable,
    indexable,
    fields,
    tags,
    movedTo,
    alsoKnownAs,
    followersUrl,
    inboxUrl,
    sharedInboxUrl,
    publicKey,
    privateKey,
    createdAt
  }: CreateActorParams
): Promise<Actor | null> => {
  const currentTime = new Date()
  // A local actor's emoji tags are resolved from its profile text unless the
  // caller passes them.
  const resolvedTags =
    tags === undefined &&
    (name || summary || fields) &&
    isConfiguredDomain(domain)
      ? await resolveLocalEmojiTags(
          db,
          `${name ?? ''} ${summary ?? ''} ${getFieldsText(fields ?? [])}`.trim()
        )
      : tags

  const settings: ActorSettings = {
    iconUrl,
    headerImageUrl,
    followersUrl,
    inboxUrl,
    sharedInboxUrl,
    ...(manuallyApprovesFollowers !== undefined
      ? { manuallyApprovesFollowers }
      : null),
    ...(discoverable !== undefined ? { discoverable } : null),
    ...(indexable !== undefined ? { indexable } : null),
    ...(fields !== undefined ? { fields } : null),
    ...(resolvedTags && resolvedTags.length > 0
      ? { tags: resolvedTags }
      : null),
    ...(movedTo ? { movedTo } : null),
    ...(alsoKnownAs && alsoKnownAs.length > 0 ? { alsoKnownAs } : null)
  }
  const actor = {
    id: actorId,
    publicId: generatePublicId(createdAt),
    type,
    username,
    domain,
    name,
    summary,
    accountId: null,
    settings: JSON.stringify(settings),
    publicKey,
    privateKey,
    deletionStatus: null,
    deletionScheduledAt: null,
    createdAt: new Date(createdAt),
    updatedAt: currentTime
  }

  await inTransaction(db, async (trx) => {
    await trx.insertInto('actors').values(actor).execute()
    await indexActorSearchDocument(trx, { id: actorId, actor })
  })
  return getActorFromId(db, { id: actorId })
}

type ActorUpdateResult = { before: Actor | null; after: Actor | null }

// The one implementation of updateActor and updateActorWithPrevious. With
// `withSnapshots` the full actor is read inside the transaction, under the row
// lock, before and after the write; without it those reads are skipped and the
// result is read after the commit, as updateActor always did.
const applyActorUpdate = async (
  db: Db,
  withSnapshots: boolean,
  {
    actorId,
    type,
    name,
    summary,
    iconUrl,
    headerImageUrl,
    manuallyApprovesFollowers,
    fields,
    tags,
    bot,
    discoverable,
    blueskyOptOutDid,
    indexable,
    hideCollections,
    attributionDomains,
    movedTo,
    alsoKnownAs,
    defaultPrivacy,
    defaultSensitive,
    defaultLanguage,
    defaultQuotePolicy,
    postLineLimit,
    readingExpandMedia,
    readingExpandSpoilers,
    readingAutoplayGifs,
    readingShowOwnPosts,
    readingShowOwnBoosts,
    readingShowCounts,
    emailNotifications,
    pushNotifications,
    notificationPolicy,
    notificationAcceptedSenders,
    appendNotificationAcceptedSenders,
    fitness,
    avatarDescription,
    headerDescription,
    showMedia,
    showMediaReplies,
    showFeatured,
    showReplies,
    showGallery,
    showFitness,
    navOrder,
    navHidden,
    getStartedHidden,

    publicKey,

    followersUrl,
    inboxUrl,
    sharedInboxUrl
  }: UpdateActorParams
): Promise<ActorUpdateResult> => {
  const row = await db
    .selectFrom('actors')
    .selectAll()
    .where('id', '=', actorId)
    .limit(1)
    .executeTakeFirst()
  if (!row) return { before: null, after: null }
  const persistedActor = asSQLActor(row)

  const persistedSettings = getCompatibleJSON<ActorSettings>(
    persistedActor.settings
  )
  // A local actor's emoji tags follow its profile text: re-resolved from the
  // updated name, summary and fields unless the caller passes tags.
  let resolvedTags = tags
  if (
    tags === undefined &&
    (name !== undefined || summary !== undefined || fields !== undefined) &&
    isConfiguredDomain(persistedActor.domain)
  ) {
    const targetName = name !== undefined ? name : (persistedActor.name ?? '')
    const targetSummary =
      summary !== undefined ? summary : (persistedActor.summary ?? '')
    const targetFields =
      fields !== undefined ? fields : (persistedSettings.fields ?? [])
    resolvedTags = await resolveLocalEmojiTags(
      db,
      `${targetName} ${targetSummary} ${getFieldsText(targetFields)}`.trim()
    )
  }
  // The explicit settings changes requested by this call (undefined fields
  // mean "no change"). Kept as a standalone object so the
  // appendNotificationAcceptedSenders path can re-apply them on top of the
  // fresh in-transaction read without losing any of them.
  const settingsUpdates: Partial<ActorSettings> = {
    ...(iconUrl ? { iconUrl } : null),
    ...(headerImageUrl ? { headerImageUrl } : null),
    ...(manuallyApprovesFollowers !== undefined
      ? { manuallyApprovesFollowers }
      : null),
    ...(resolvedTags !== undefined ? { tags: resolvedTags } : null),
    ...(bot !== undefined ? { bot } : null),
    ...(discoverable !== undefined ? { discoverable } : null),
    ...(blueskyOptOutDid !== undefined ? { blueskyOptOutDid } : null),
    ...(indexable !== undefined ? { indexable } : null),
    ...(hideCollections !== undefined ? { hideCollections } : null),
    ...(attributionDomains !== undefined ? { attributionDomains } : null),
    ...(movedTo ? { movedTo } : null),
    ...(alsoKnownAs && alsoKnownAs.length > 0 ? { alsoKnownAs } : null),
    ...(defaultPrivacy !== undefined ? { defaultPrivacy } : null),
    ...(defaultSensitive !== undefined ? { defaultSensitive } : null),
    ...(defaultLanguage !== undefined ? { defaultLanguage } : null),
    ...(defaultQuotePolicy !== undefined ? { defaultQuotePolicy } : null),
    ...(postLineLimit !== undefined ? { postLineLimit } : null),
    ...(readingExpandMedia !== undefined ? { readingExpandMedia } : null),
    ...(readingExpandSpoilers !== undefined ? { readingExpandSpoilers } : null),
    ...(readingAutoplayGifs !== undefined ? { readingAutoplayGifs } : null),
    ...(readingShowOwnPosts !== undefined ? { readingShowOwnPosts } : null),
    ...(readingShowOwnBoosts !== undefined ? { readingShowOwnBoosts } : null),
    ...(readingShowCounts !== undefined ? { readingShowCounts } : null),
    ...(emailNotifications !== undefined ? { emailNotifications } : null),
    ...(pushNotifications !== undefined ? { pushNotifications } : null),
    ...(notificationPolicy !== undefined ? { notificationPolicy } : null),
    ...(notificationAcceptedSenders !== undefined
      ? { notificationAcceptedSenders }
      : null),
    // appendNotificationAcceptedSenders is handled inside the transaction
    // with a fresh read to prevent lost-update races.
    ...(fitness !== undefined ? { fitness } : null),
    ...(avatarDescription !== undefined ? { avatarDescription } : null),
    ...(headerDescription !== undefined ? { headerDescription } : null),
    ...(showMedia !== undefined ? { showMedia } : null),
    ...(showMediaReplies !== undefined ? { showMediaReplies } : null),
    ...(showFeatured !== undefined ? { showFeatured } : null),
    ...(showReplies !== undefined ? { showReplies } : null),
    ...(showGallery !== undefined ? { showGallery } : null),
    ...(showFitness !== undefined ? { showFitness } : null),
    ...(navOrder !== undefined ? { navOrder } : null),
    ...(navHidden !== undefined ? { navHidden } : null),
    ...(getStartedHidden !== undefined ? { getStartedHidden } : null),

    ...(followersUrl ? { followersUrl } : null),
    ...(inboxUrl ? { inboxUrl } : null),
    ...(sharedInboxUrl ? { sharedInboxUrl } : null)
  }
  // A null iconUrl/headerImageUrl means "explicitly clear this field"
  // (distinct from undefined = "no change"). ActorSettings types these as
  // optional strings, so the key is dropped rather than stored as null, the
  // same way on every derived settings object.
  const applyExplicitClears = (target: ActorSettings): ActorSettings => {
    if (iconUrl === null) delete target.iconUrl
    if (headerImageUrl === null) delete target.headerImageUrl
    if (movedTo === null) delete target.movedTo
    if (alsoKnownAs?.length === 0) delete target.alsoKnownAs
    return target
  }

  const currentTime = new Date()
  const columnUpdates = {
    ...(type ? { type } : null),
    // `undefined` is "no change"; an empty string clears the display name or
    // bio. Callers that must not wipe a stored value (a remote refresh whose
    // document has none) leave the key out, as `getPersistableProfile` does.
    ...(name !== undefined ? { name } : null),
    ...(summary !== undefined ? { summary } : null),
    ...(publicKey ? { publicKey } : null)
  }

  let before: Actor | null = null
  let after: Actor | null = null
  // `indexable` as the row held it under the lock, so a concurrent update
  // cannot make this write miss an opt-out or an opt-in.
  let wasIndexable = persistedSettings.indexable === true
  await inTransaction(db, async (trx) => {
    // Re-read the settings inside the transaction (with a row lock on
    // PostgreSQL; SQLite runs one connection, so the read is already atomic
    // with the write) and build the result on that row, not on the snapshot
    // read before the transaction. A job that committed in between, such as
    // markActorProfileFieldsVerified, would otherwise be overwritten with the
    // stale values, and every key this call does not set (`linksCheckedAt`,
    // verification of unchanged fields) is carried over from the fresh row.
    const freshActor = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    const freshSettings = freshActor
      ? getCompatibleJSON<ActorSettings>(
          freshActor.settings as string | ActorSettings
        )
      : persistedSettings
    wasIndexable = freshSettings.indexable === true
    // The row as it stands under the lock, for a caller that must compare what
    // this write changes against the state it really replaced.
    if (withSnapshots) before = await getActorFromId(trx, { id: actorId })
    let settings = applyExplicitClears({
      ...freshSettings,
      ...settingsUpdates,
      ...(fields !== undefined
        ? { fields: carryOverFieldVerification(fields, freshSettings.fields) }
        : null)
    })

    if (appendNotificationAcceptedSenders !== undefined) {
      const existing = new Set(freshSettings?.notificationAcceptedSenders ?? [])
      const toAdd = appendNotificationAcceptedSenders.filter(
        (id) => !existing.has(id)
      )
      settings = {
        ...settings,
        notificationAcceptedSenders: [...existing, ...toAdd]
      }
    }

    await trx
      .updateTable('actors')
      .set({
        ...columnUpdates,
        settings: JSON.stringify(settings),
        updatedAt: currentTime
      })
      .where('id', '=', actorId)
      .execute()
    await indexActorSearchDocument(trx, {
      id: actorId,
      actor: {
        ...persistedActor,
        ...columnUpdates,
        settings: JSON.stringify(settings)
      }
    })
    if (withSnapshots) after = await getActorFromId(trx, { id: actorId })
  })
  // A remote author's posts leave the semantic index when they opt out, and
  // are looked at again when they opt back in.
  if (indexable === false && wasIndexable) notifyActorUnindexed(actorId)
  if (indexable === true && !wasIndexable) notifyActorIndexed(actorId)
  return {
    before,
    after: withSnapshots ? after : await getActorFromId(db, { id: actorId })
  }
}

export const updateActor = async (
  db: Db,
  params: UpdateActorParams
): Promise<Actor | null> => (await applyActorUpdate(db, false, params)).after

// Remote rename in place (Mastodon's `rename_account!`): a WebFinger-confirmed
// new handle for the same actor id. One transaction under the actor row lock.
// Another stale REMOTE row that still holds the handle must not fail the
// `actors_username_domain_unique` index, so its handle is displaced the way
// Mastodon's `invalidate_username!` does — an invalid tombstone built from its
// id, which no lookup or re-record can ever match. A LOCAL holder, or a
// handle another actor's ledger row reserves, refuses the write instead: a
// local actor's handle never comes from the network. The search documents of
// both rows are re-indexed in the same transaction.
export const updateRemoteActorHandle = async (
  db: Db,
  { actorId, username, domain }: UpdateRemoteActorHandleParams
): Promise<Actor | null> => {
  const targetDomain = domain.toLowerCase()
  const written = await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx.selectFrom('actors').selectAll().where('id', '=', actorId).limit(1)
    ).executeTakeFirst()
    if (!row?.id) return false
    if (row.privateKey) return false
    const sameHandle =
      String(row.username ?? '').toLowerCase() === username.toLowerCase() &&
      String(row.domain ?? '').toLowerCase() === targetDomain
    if (sameHandle) return true

    // The ledger reserves retired (and current) handles for the actor that
    // holds them: a remote rename never takes one.
    const ledgerActorId = await getActorIdFromHandle(trx, {
      username,
      domain: targetDomain
    })
    if (ledgerActorId && ledgerActorId !== actorId) return false

    const staleRow = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .selectAll()
        .where(sql`lower(${sql.ref('username')})`, '=', username.toLowerCase())
        .where(sql`lower(${sql.ref('domain')})`, '=', targetDomain)
        .where('id', '!=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (staleRow?.id) {
      if (staleRow.privateKey) return false
      // The leading `!` keeps the tombstone outside every valid remote
      // username; the id tail keeps it under the column limit and distinct
      // from any other displaced row.
      const invalidatedUsername = `!${staleRow.id.slice(-254)}`
      await trx
        .updateTable('actors')
        .set({ username: invalidatedUsername, updatedAt: new Date() })
        .where('id', '=', staleRow.id)
        .execute()
      await indexActorSearchDocument(trx, { id: staleRow.id })
    }

    await trx
      .updateTable('actors')
      .set({
        username,
        domain: targetDomain,
        updatedAt: new Date()
      })
      .where('id', '=', actorId)
      .execute()
    await indexActorSearchDocument(trx, { id: actorId })
    return true
  })
  return written ? getActorFromId(db, { id: actorId }) : null
}

// updateActor that also returns the actor as it was under the write's row lock
// (`before`, null when the actor is gone) next to the result (`after`), both
// read in the transaction. A caller that decides from the difference, such as
// whether to federate an Update, must not compare with a row it read before
// the call: a concurrent save may have committed in between.
export const updateActorWithPrevious = (
  db: Db,
  params: UpdateActorParams
): Promise<ActorUpdateResult> => applyActorUpdate(db, true, params)

export const updateActorAliases = async (
  db: Db,
  { actorId, add, remove, max }: UpdateActorAliasesParams
): Promise<UpdateActorAliasesResult> => {
  return inTransaction(db, async (trx) => {
    const freshActor = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()

    if (!freshActor) {
      return { status: 'no-actor' }
    }

    const freshSettings =
      getCompatibleJSON<ActorSettings>(
        freshActor.settings as string | ActorSettings
      ) ?? {}
    const currentAliases = freshSettings.alsoKnownAs ?? []
    let nextAliases = [...currentAliases]

    if (remove !== undefined) {
      const exists = nextAliases.some((alias) => actorIdsMatch(alias, remove))
      if (!exists) {
        return { status: 'not-found' }
      }
      nextAliases = nextAliases.filter((alias) => !actorIdsMatch(alias, remove))
    }

    if (add !== undefined) {
      const duplicate = nextAliases.some((alias) => actorIdsMatch(alias, add))
      if (duplicate) {
        return { status: 'duplicate' }
      }
      if (nextAliases.length >= max) {
        return { status: 'limit' }
      }
      nextAliases = [...nextAliases, add]
    }

    const nextSettings: ActorSettings = { ...freshSettings }
    if (nextAliases.length > 0) {
      nextSettings.alsoKnownAs = nextAliases
    } else {
      delete nextSettings.alsoKnownAs
    }

    await trx
      .updateTable('actors')
      .set({
        settings: JSON.stringify(nextSettings),
        updatedAt: new Date()
      })
      .where('id', '=', actorId)
      .execute()

    return { status: 'ok', aliases: nextAliases }
  })
}

// Stamps `verifiedAt` on the stored profile fields whose value is one of
// `values`, the values the verification job checked, and `linksCheckedAt` with
// `checkedAt` on every call, whatever the outcome. The row is re-read under
// a lock and only fields that still hold such a value and are not verified yet
// change, so a profile edited while the job ran keeps its newer fields as they
// are. Only the settings JSON is written: `updatedAt` is the remote refresh
// clock and the profile text did not change, so it does not move.
export const markActorProfileFieldsVerified = async (
  db: Db,
  {
    actorId,
    values,
    verifiedAt,
    checkedAt
  }: MarkActorProfileFieldsVerifiedParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    const checked = new Set(values)
    let changed = false
    const fields = (settings.fields ?? []).map((field) => {
      if (field.verifiedAt || !checked.has(field.value)) return field
      changed = true
      return { ...field, verifiedAt }
    })
    await trx
      .updateTable('actors')
      .set({
        settings: JSON.stringify({
          ...settings,
          ...(changed ? { fields } : null),
          linksCheckedAt: checkedAt
        })
      })
      .where('id', '=', actorId)
      .execute()
  })
}

export const setActorFollowersSyncBackoff = async (
  db: Db,
  { actorId, digest, until }: SetActorFollowersSyncBackoffParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    await trx
      .updateTable('actors')
      .set({
        settings: JSON.stringify({
          ...settings,
          followersSyncBackoff: { digest, until }
        })
      })
      .where('id', '=', actorId)
      .execute()
  })
}

// Mastodon's `move_in_progress:<account_id>` key: stores the claim in the
// actor's settings JSON (no schema change). The row is read under a lock, so
// two concurrent Moves cannot both claim. A claim older than `windowMs` is
// expired, and the activity that holds the claim may claim again for the same
// target, which is what lets a retry of the same Move run.
export const claimActorMove = async (
  db: Db,
  { actorId, activityId, target, now, windowMs }: ClaimActorMoveParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return false
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    const held = settings.moveProcessing
    const live = held !== undefined && now - held.at < windowMs
    // Within the window only a retry of the same Move (same activity and same
    // target) gets in; the same activity id cannot be reused for another target.
    if (live && (held.activityId !== activityId || held.target !== target)) {
      return false
    }
    // A retry keeps the original time so it cannot extend the window.
    const claim = live ? held : { at: now, activityId, target }
    await trx
      .updateTable('actors')
      .set({ settings: JSON.stringify({ ...settings, moveProcessing: claim }) })
      .where('id', '=', actorId)
      .execute()
    return true
  })

export const clearActorMove = async (
  db: Db,
  { actorId, activityId }: ClearActorMoveParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    if (settings.moveProcessing?.activityId !== activityId) return
    // A verified move holds its 7-day claim even if a replay fails later.
    if (settings.moveProcessing.verified) return
    delete settings.moveProcessing
    await trx
      .updateTable('actors')
      .set({ settings: JSON.stringify(settings) })
      .where('id', '=', actorId)
      .execute()
  })
}

export const markActorMoveVerified = async (
  db: Db,
  { actorId, activityId }: MarkActorMoveVerifiedParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    const held = settings.moveProcessing
    if (!held || held.activityId !== activityId || held.verified) return
    await trx
      .updateTable('actors')
      .set({
        settings: JSON.stringify({
          ...settings,
          moveProcessing: { ...held, verified: true }
        })
      })
      .where('id', '=', actorId)
      .execute()
  })
}

// Recorded once every follower job of a verified Move was published: a later
// run of the same activity then has nothing left to do. Only the claim of this
// activity is touched, so an expired claim replaced by a new one is not marked.
export const markActorMoveQueued = async (
  db: Db,
  { actorId, activityId }: MarkActorMoveQueuedParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    const row = await forUpdate(
      trx,
      trx
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', actorId)
        .limit(1)
    ).executeTakeFirst()
    if (!row) return
    const settings = getCompatibleJSON<ActorSettings>(
      row.settings as string | ActorSettings
    )
    const held = settings.moveProcessing
    if (!held || held.activityId !== activityId || !held.verified) return
    if (held.queued) return
    await trx
      .updateTable('actors')
      .set({
        settings: JSON.stringify({
          ...settings,
          moveProcessing: { ...held, queued: true }
        })
      })
      .where('id', '=', actorId)
      .execute()
  })
}

export const updateNotificationPolicy = async (
  db: Db,
  { actorId, ...partial }: UpdateNotificationPolicyParams
): Promise<NotificationPolicy> => {
  const current = await getNotificationPolicy(db, { actorId })
  const notificationPolicy: NotificationPolicy = { ...current, ...partial }
  await updateActor(db, { actorId, notificationPolicy })
  return notificationPolicy
}

export const deleteActor = async (
  db: Db,
  { actorId }: DeleteActorParams
): Promise<void> => {
  await inTransaction(db, async (trx) => {
    await trx.deleteFrom('actors').where('id', '=', actorId).execute()
    await deleteActorSearchDocument(trx, { id: actorId })
  })
}

// Sets the deletion columns and re-indexes the actor, whose search document
// leaves the index while a deletion is pending. A scheduled or cancelled
// deletion also announces the actor's hosted repo to relays, in the same
// transaction as the status write. `when` limits the change to a row still in
// the state it expects, in the same statement; answers whether it was.
const setDeletionState = (
  db: Db,
  actorId: string,
  values: {
    deletionStatus: 'scheduled' | 'deleting' | null
    deletionScheduledAt?: Date | null
  },
  pdsAccountEvent?: {
    active: boolean
    status?: PdsAccountEventStatus
    requireEffectiveActive?: boolean
  },
  when?: Expression<SqlBool>
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const { numUpdatedRows } = await trx
      .updateTable('actors')
      .set({ ...values, updatedAt: new Date() })
      .where('id', '=', actorId)
      .$if(when !== undefined, (qb) => qb.where(when!))
      .executeTakeFirst()
    if (when && numUpdatedRows === 0n) return false
    await indexActorSearchDocument(trx, { id: actorId })
    if (pdsAccountEvent) {
      // Loaded on use: a static import would close an import cycle through
      // the PDS queries back to this module.
      const { appendPdsAccountStatusEvent } =
        await import('@/lib/services/pds/accountEvents')
      await appendPdsAccountStatusEvent(trx, { actorId, ...pdsAccountEvent })
    }
    return true
  })

/**
 * Schedules the deletion of a profile its owner asked to delete, unless it is
 * the account's default profile, the last one that stays, or on its way out
 * already. Decided behind a lock on the account's row, so that two requests at
 * once cannot each count the other's profile as the one that stays, and
 * `setDefaultActor`, which takes the same lock, cannot pick it meanwhile.
 */
export const scheduleOwnedActorDeletion = (
  db: Db,
  { accountId, actorId, scheduledAt }: ScheduleOwnedActorDeletionParams
): Promise<OwnedActorDeletionResult> =>
  inTransaction(db, async (trx): Promise<OwnedActorDeletionResult> => {
    const account = await forUpdate(
      trx,
      trx
        .selectFrom('accounts')
        .select('defaultActorId')
        .where('id', '=', accountId)
    ).executeTakeFirst()
    const profiles = await trx
      .selectFrom('actors')
      .select(['id', 'deletionStatus', 'suspendedAt'])
      .where('accountId', '=', accountId)
      // A hosted Bluesky identity is no profile the account can act as.
      .where(isLocalActor)
      .execute()
    const profile = profiles.find(({ id }) => id === actorId)
    if (!account || !profile) return 'not-found'
    // The moderators' to delete or restore.
    if (profile.suspendedAt) return 'suspended'
    if (account.defaultActorId === actorId) return 'default'
    if (profile.deletionStatus) return 'already-scheduled'
    if (
      !profiles.some(
        ({ id, deletionStatus }) => id !== actorId && !deletionStatus
      )
    ) {
      return 'last'
    }
    await scheduleActorDeletion(trx, { actorId, scheduledAt })
    return 'scheduled'
  })

// Never puts a `deleting` actor back to `scheduled`, where it could be cancelled.
export const scheduleActorDeletion = async (
  db: Db,
  { actorId, scheduledAt }: ScheduleActorDeletionParams
): Promise<void> => {
  await setDeletionState(
    db,
    actorId,
    {
      deletionStatus: 'scheduled',
      deletionScheduledAt: scheduledAt
    },
    { active: false, status: 'deactivated' },
    expressionBuilder<DB, 'actors'>()(
      'deletionStatus',
      'is distinct from',
      'deleting'
    )
  )
}

// Only a deletion that has not started can be cancelled: a `deleting` profile
// may have lost files already.
export const cancelActorDeletion = (
  db: Db,
  { actorId }: CancelActorDeletionParams
): Promise<boolean> =>
  setDeletionState(
    db,
    actorId,
    {
      deletionStatus: null,
      deletionScheduledAt: null
    },
    { active: true, requireEffectiveActive: true },
    expressionBuilder<DB, 'actors'>()('deletionStatus', '=', 'scheduled')
  )

// How long a worker has a deletion to itself. Longer than any job deadline; a
// worker that outlives it is still stopped by the row lock in deleteActorData.
export const ACTOR_DELETION_LEASE_MS = 15 * 60 * 1000

// Claims a due deletion for one worker and answers until when it holds it, or
// null when there is nothing to claim: cancelled, not due yet, or held by
// another worker. While an actor is `deleting`, `deletionScheduledAt` is the
// time the next worker may take over; a row without one was started by a
// version that stored no such time, and is free.
export const startActorDeletion = async (
  db: Db,
  { actorId }: StartActorDeletionParams
): Promise<Date | null> => {
  const now = new Date()
  const leaseUntil = new Date(now.getTime() + ACTOR_DELETION_LEASE_MS)
  const eb = expressionBuilder<DB, 'actors'>()
  const claimed = await setDeletionState(
    db,
    actorId,
    { deletionStatus: 'deleting', deletionScheduledAt: leaseUntil },
    undefined,
    eb.and([
      eb('deletionStatus', 'in', ['scheduled', 'deleting']),
      eb.or([
        eb('deletionScheduledAt', 'is', null),
        eb('deletionScheduledAt', '<=', timestampValue(now))
      ])
    ])
  )
  return claimed ? leaseUntil : null
}

// Gives up a claim after a failure, so the queue's retry or the next sweep can
// take over at once. The actor stays `deleting`. Does nothing once another
// worker holds it.
export const releaseActorDeletion = async (
  db: Db,
  { actorId, leaseUntil }: ReleaseActorDeletionParams
): Promise<void> => {
  await db
    .updateTable('actors')
    .set({ deletionScheduledAt: new Date() })
    .where('id', '=', actorId)
    .where('deletionStatus', '=', 'deleting')
    .where('deletionScheduledAt', '=', timestampValue(leaseUntil))
    .execute()
}
