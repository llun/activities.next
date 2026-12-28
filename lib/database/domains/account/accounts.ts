// Accounts and the actors minted for them: sign-up, lookups, confirmation,
// provider links and profile fields. E-mail change and password reset live in
// ./credentials.ts and sessions in ./sessions.ts; ./queries.ts binds all three.
import {
  type CountSignUpsParams,
  type CreateAccountParams,
  type CreateActorForAccountParams,
  type GetAccountBirthDateParams,
  type GetAccountFromEmailParams,
  type GetAccountFromIdParams,
  type GetActorsForAccountParams,
  type IsAccountExistsParams,
  type IsUsernameExistsParams,
  ProfileLimitReachedError,
  type SetDefaultActorParams,
  SignUpLimitReachedError,
  type UpdateAccountBirthDateParams,
  type UpdateAccountImageParams,
  type UpdateAccountNameParams,
  type VerifyAccountParams
} from '@/lib/database/domains/account/types'
import { getActorIdFromHandle } from '@/lib/database/domains/actorHandle/queries'
import { indexActorSearchDocument } from '@/lib/database/domains/search/accounts'
import { type Db, inTransaction } from '@/lib/database/kysely'
import {
  getCounterValues,
  increaseCounterValue
} from '@/lib/database/kysely/counter'
import { incrementBucket } from '@/lib/database/kysely/counterBucket'
import { forUpdate, timestampValue } from '@/lib/database/kysely/dialect'
import { findActorRowByUsername } from '@/lib/database/kysely/usernameMatch'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { CounterKey } from '@/lib/database/utils/counter'
import { toDomainAccount } from '@/lib/database/utils/toDomainAccount'
import type { ActorSettings, SQLAccount } from '@/lib/types/database/rows'
import type { Account } from '@/lib/types/domain/account'
import { Actor } from '@/lib/types/domain/actor'
import {
  getLocalActorFollowersId,
  getLocalActorId,
  getLocalActorInboxId,
  getLocalActorSharedInboxId
} from '@/lib/utils/activitypubId'
import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { normalizeEmail } from '@/lib/utils/normalizeEmail'
import { normalizeUsername } from '@/lib/utils/normalizeUsername'
import { generatePublicId } from '@/lib/utils/publicId'

// The provider name of an account's password row in `account_providers`.
export const CREDENTIAL_PROVIDER = 'credential'

// Emails are normalized (trimmed + lowercased) inside every query that stores
// or looks up by email so storage and lookup can never disagree on casing. This
// is the most robust place for it — it cannot be bypassed by a caller that
// forgets to normalize first. See `lib/utils/normalizeEmail.ts`.

export const selectAccount = (db: Db) => db.selectFrom('accounts').selectAll()

const toAccount = (row: object): Account => toDomainAccount(row as SQLAccount)

// The actor row a local mint path writes. `username` must already be
// normalized: it is interpolated into the actor id, so the column and the
// ActivityPub id are derived from one value and cannot drift.
const getLocalActorRow = ({
  accountId,
  username,
  domain,
  privateKey,
  publicKey,
  currentTime
}: {
  accountId: string
  username: string
  domain: string
  privateKey: string
  publicKey: string
  currentTime: Date
}) => {
  const actorId = getLocalActorId({ domain, username })
  const actorSettings: ActorSettings = {
    followersUrl: getLocalActorFollowersId(actorId),
    inboxUrl: getLocalActorInboxId(actorId),
    sharedInboxUrl: getLocalActorSharedInboxId(domain),
    // A new profile takes followers at once, as on Mastodon. Written out,
    // because an unset flag still reads as true: that is what every profile
    // made before this was written has, and those keep holding followers.
    manuallyApprovesFollowers: false
  }
  return {
    id: actorId,
    publicId: generatePublicId(),
    type: 'Person' as const,
    accountId,
    username,
    domain,
    settings: JSON.stringify(actorSettings),
    publicKey,
    privateKey,
    createdAt: currentTime,
    updatedAt: currentTime
  }
}

export const isAccountExists = async (
  db: Db,
  { email }: IsAccountExistsParams
): Promise<boolean> => {
  const result = await db
    .selectFrom('accounts')
    .select((eb) => eb.fn.count('id').as('count'))
    .where('email', '=', normalizeEmail(email))
    .executeTakeFirst()
  return Number(result?.count ?? 0) > 0
}

export const isUsernameExists = async (
  db: Db,
  { username, domain }: IsUsernameExistsParams
): Promise<boolean> =>
  // Case-insensitive, so an existing `Alice` refuses a new `alice`. Without
  // this the two creation paths would mint a second actor whose handle is
  // indistinguishable from the first one's to every case-insensitive client.
  // The handle ledger counts too — every row, current or replaced, of any
  // actor — because a renamed or deleted actor's handle stays reserved
  // forever, and both username and domain fold here.
  Boolean(await findActorRowByUsername(db, { username, domain })) ||
  Boolean(
    await getActorIdFromHandle(db, {
      username,
      domain: domain.toLowerCase()
    })
  )

export const countSignUps = async (
  db: Db,
  { domain, since }: CountSignUpsParams
): Promise<number> => {
  const { count } = await db
    .selectFrom('accounts')
    .select((eb) => eb.fn.countAll().as('count'))
    .where('signUpDomain', '=', domain)
    .where('createdAt', '>', timestampValue(since))
    .executeTakeFirstOrThrow()
  return Number(count)
}

export const createAccount = async (
  db: Db,
  {
    email,
    username: rawUsername,
    name,
    passwordHash,
    verificationCode,
    domain,
    privateKey,
    publicKey,
    plan = null,
    billingInterval = null,
    signUpLimit = null
  }: CreateAccountParams
): Promise<string> => {
  const normalizedEmail = normalizeEmail(email)
  // Normalized here as well as in the request schema for the same reason
  // emails are: a caller reaching this query directly cannot produce a
  // mixed-case handle. It matters more than it does for email — `username` is
  // interpolated into the actor id, so the column and the ActivityPub id are
  // derived from one value and cannot drift.
  //
  // NOT the only place a local actor row is written: `createActorForAccount`
  // is the second account-facing mint path, and `getFederationSigningActor`
  // (`actor.ts`) inserts its own row bypassing both. Each has to make this
  // one-variable argument for itself.
  const username = normalizeUsername(rawUsername)
  const accountId = crypto.randomUUID()
  const currentTime = new Date()
  const actor = getLocalActorRow({
    accountId,
    username,
    domain,
    privateKey,
    publicKey,
    currentTime
  })

  // The account, its actor, the credential provider, the service counters and
  // the actor's search document commit together or not at all.
  const signUpDomain = normalizeServedDomainChoice(domain)
  await inTransaction(db, async (trx) => {
    if (signUpLimit && signUpDomain) {
      // Locked, so that sign-ups at the same moment are counted one after the
      // other. SQLite runs one transaction at a time.
      await forUpdate(
        trx,
        trx
          .selectFrom('domains')
          .select('id')
          .where('domain', '=', signUpDomain)
      ).executeTakeFirst()
      const count = await countSignUps(trx, {
        domain: signUpDomain,
        since: signUpLimit.since
      })
      if (count >= signUpLimit.max) throw new SignUpLimitReachedError()
    }
    await trx
      .insertInto('accounts')
      .values({
        id: accountId,
        email: normalizedEmail,
        name: name || null,
        passwordHash,
        // `verifiedAt` is written EXPLICITLY as null for a pending
        // registration. Omitting it does not leave the column unset: it carries
        // `DEFAULT CURRENT_TIMESTAMP` (20230824181927_add_accounts_verification),
        // so the database stamped `now()` on every account that was still
        // awaiting confirmation and `canCreateSessionForAccount`'s `verifiedAt`
        // test could never fire. Credential sign-in was still refused —
        // better-auth's own `requireEmailVerification` reads `emailVerified`,
        // which this branch correctly leaves false — so this repairs a
        // defence-in-depth check rather than an open door.
        ...(verificationCode
          ? { verificationCode, verifiedAt: null }
          : { verifiedAt: currentTime, emailVerified: true }),
        // A free account is approved at creation. One that has to pay is
        // approved by its first payment (lib/services/billing/stripe).
        approvedAt: plan ? null : currentTime,
        // The domain of the first actor, written with it: the sign-in
        // allowed-emails gate reads this rather than the account's oldest
        // remaining actor, which deleting the first one would change.
        signUpDomain,
        createdAt: currentTime,
        updatedAt: currentTime
      })
      .execute()
    if (plan) {
      await trx
        .insertInto('billing_subscriptions')
        .values({
          accountId,
          plan,
          billingInterval,
          status: 'pending',
          provider: 'stripe',
          createdAt: currentTime,
          updatedAt: currentTime
        })
        .execute()
    }
    await trx.insertInto('actors').values(actor).execute()
    // The current handle ledger row commits with the actor. A handle any
    // ledger row already holds — current or retired, of any actor — refuses
    // the mint here exactly the way the actors unique index refuses an
    // existing actor: the folded unique index rejects the insert and the
    // transaction rolls back.
    await trx
      .insertInto('actor_handles')
      .values({
        id: generatePublicId(),
        actorId: actor.id,
        username,
        domain: domain.toLowerCase(),
        createdAt: currentTime,
        replacedAt: null
      })
      .execute()
    await trx
      .insertInto('account_providers')
      .values({
        id: `credential_${accountId}`,
        accountId,
        provider: CREDENTIAL_PROVIDER,
        providerId: accountId,
        password: passwordHash,
        createdAt: currentTime,
        updatedAt: currentTime
      })
      .execute()
    await increaseCounterValue(
      trx,
      CounterKey.nodeinfoTotalUsers(),
      1,
      currentTime
    )
    await increaseCounterValue(
      trx,
      CounterKey.serviceTotalAccounts(),
      1,
      currentTime
    )
    await increaseCounterValue(
      trx,
      CounterKey.serviceTotalActors(),
      1,
      currentTime
    )
    await incrementBucket(trx, 'accounts', 1, currentTime)
    await incrementBucket(trx, 'actors', 1, currentTime)
    await indexActorSearchDocument(trx, { id: actor.id, actor })
  })

  return accountId
}

export const getAccountFromId = async (
  db: Db,
  { id }: GetAccountFromIdParams
): Promise<Account | null> => {
  const account = await selectAccount(db)
    .where('id', '=', id)
    .limit(1)
    .executeTakeFirst()
  return account ? toAccount(account) : null
}

export const getAccountFromEmail = async (
  db: Db,
  { email }: GetAccountFromEmailParams
): Promise<Account | null> => {
  const account = await selectAccount(db)
    .where('email', '=', normalizeEmail(email))
    .limit(1)
    .executeTakeFirst()
  return account ? toAccount(account) : null
}

export const verifyAccount = async (
  db: Db,
  { verificationCode }: VerifyAccountParams
): Promise<Account | null> => {
  if (!verificationCode) return null

  const account = await db
    .selectFrom('accounts')
    .select('id')
    .where('verificationCode', '=', verificationCode)
    // A disabled account stays as it was: confirming it grants nothing, and
    // a moderator's freeze should not be changed by a link.
    .where('disabledAt', 'is', null)
    .limit(1)
    .executeTakeFirst()
  if (!account) return null

  const currentTime = new Date()
  const result = await db
    .updateTable('accounts')
    .set({
      verificationCode: '',
      verifiedAt: currentTime,
      emailVerified: true,
      emailVerifiedAt: currentTime,
      updatedAt: currentTime
    })
    .where('id', '=', account.id)
    // The code proves one address, and `repointUnconfirmedAccountEmail` swaps
    // the two together: a swap that lands after the read above must make this
    // match nothing, or the new address counts as confirmed unproven.
    .where('verificationCode', '=', verificationCode)
    .where('disabledAt', 'is', null)
    .executeTakeFirst()
  if (Number(result.numUpdatedRows) === 0) return null
  return getAccountFromId(db, { id: account.id })
}

export const createActorForAccount = async (
  db: Db,
  {
    accountId,
    username: rawUsername,
    domain,
    privateKey,
    publicKey,
    maxProfiles
  }: CreateActorForAccountParams
): Promise<string> => {
  // See createAccount: the local mint paths normalize so the stored username
  // and the actor id it is interpolated into always agree.
  const username = normalizeUsername(rawUsername)
  const currentTime = new Date()
  const actor = getLocalActorRow({
    accountId,
    username,
    domain,
    privateKey,
    publicKey,
    currentTime
  })

  await inTransaction(db, async (trx) => {
    if (maxProfiles != null) {
      // The account's row is locked first, so two requests at once are counted
      // one after the other.
      await forUpdate(
        trx,
        trx.selectFrom('accounts').select('id').where('id', '=', accountId)
      ).executeTakeFirst()
      const { count } = await trx
        .selectFrom('actors')
        .select((eb) => eb.fn.countAll().as('count'))
        .where('accountId', '=', accountId)
        .where(isLocalActor)
        .executeTakeFirstOrThrow()
      if (Number(count) >= maxProfiles) throw new ProfileLimitReachedError()
    }
    await trx.insertInto('actors').values(actor).execute()
    // See createAccount: the current ledger row commits with the actor and
    // its folded unique index refuses a handle any ledger row holds.
    await trx
      .insertInto('actor_handles')
      .values({
        id: generatePublicId(),
        actorId: actor.id,
        username,
        domain: domain.toLowerCase(),
        createdAt: currentTime,
        replacedAt: null
      })
      .execute()
    await increaseCounterValue(
      trx,
      CounterKey.serviceTotalActors(),
      1,
      currentTime
    )
    await incrementBucket(trx, 'actors', 1, currentTime)
    await indexActorSearchDocument(trx, { id: actor.id, actor })
  })

  return actor.id
}

export const getActorsForAccount = async (
  db: Db,
  { accountId }: GetActorsForAccountParams
): Promise<Actor[]> => {
  const sqlActors = await db
    .selectFrom('actors')
    .selectAll()
    .$narrowType<{ id: string }>()
    .where('accountId', '=', accountId)
    // A hosted Bluesky identity's actor row carries the owner's accountId but
    // is not a profile the account can act as (switcher, session and OAuth
    // actor selection, /api/v1/actors).
    .where(isLocalActor)
    // Callers pick "the account's first actor" when there is no default, so the
    // order has to be the same on every backend: the first-created actor first,
    // with the id settling actors that share a createdAt. Without it PostgreSQL
    // returns rows in whatever order the heap happens to hold them.
    .orderBy('createdAt', 'asc')
    .orderBy('id', 'asc')
    .execute()
  if (sqlActors.length === 0) return []

  const account = await selectAccount(db)
    .where('id', '=', accountId)
    .limit(1)
    .executeTakeFirst()
  if (!account) return []

  const results: Actor[] = []

  for (const sqlActor of sqlActors) {
    const settings = (sqlActor.settings ?? {}) as ActorSettings

    // The counters and the latest status are read in one transaction.
    const [counters, lastStatus] = await inTransaction(db, (trx) =>
      Promise.all([
        getCounterValues(trx, [
          CounterKey.totalFollowers(sqlActor.id),
          CounterKey.totalFollowing(sqlActor.id),
          CounterKey.totalStatus(sqlActor.id)
        ]),
        trx
          .selectFrom('statuses')
          .select('createdAt')
          .where('actorId', '=', sqlActor.id)
          .orderBy('createdAt', 'desc')
          .limit(1)
          .executeTakeFirst()
      ])
    )

    const actor = Actor.parse({
      id: sqlActor.id,
      publicId: sqlActor.publicId ?? null,
      type: sqlActor.type ?? 'Person',
      username: sqlActor.username,
      domain: sqlActor.domain,
      ...(sqlActor.name ? { name: sqlActor.name } : null),
      ...(sqlActor.summary ? { summary: sqlActor.summary } : null),
      ...(settings.iconUrl ? { iconUrl: settings.iconUrl } : null),
      ...(settings.headerImageUrl
        ? { headerImageUrl: settings.headerImageUrl }
        : null),
      manuallyApprovesFollowers: settings.manuallyApprovesFollowers ?? true,
      // The settings pages read these off the session actor, as getActor does.
      ...(settings.discoverable !== undefined
        ? { discoverable: settings.discoverable }
        : null),
      ...(settings.indexable !== undefined
        ? { indexable: settings.indexable }
        : null),
      // The cookie-session actor must carry the move pointer too, or the
      // posting entry points cannot refuse a moved account.
      ...(settings.movedTo ? { movedTo: settings.movedTo } : null),
      ...(settings.readingExpandMedia !== undefined
        ? { readingExpandMedia: settings.readingExpandMedia }
        : null),
      ...(settings.readingExpandSpoilers !== undefined
        ? { readingExpandSpoilers: settings.readingExpandSpoilers }
        : null),
      ...(settings.readingAutoplayGifs !== undefined
        ? { readingAutoplayGifs: settings.readingAutoplayGifs }
        : null),
      ...(settings.readingShowOwnPosts !== undefined
        ? { readingShowOwnPosts: settings.readingShowOwnPosts }
        : null),
      ...(settings.readingShowOwnBoosts !== undefined
        ? { readingShowOwnBoosts: settings.readingShowOwnBoosts }
        : null),
      ...(settings.readingShowCounts !== undefined
        ? { readingShowCounts: settings.readingShowCounts }
        : null),
      followersUrl: settings.followersUrl,
      inboxUrl: settings.inboxUrl,
      sharedInboxUrl: settings.sharedInboxUrl,
      publicKey: sqlActor.publicKey,
      ...(sqlActor.privateKey ? { privateKey: sqlActor.privateKey } : null),
      account: toAccount(account),
      followingCount: counters[CounterKey.totalFollowing(sqlActor.id)] ?? 0,
      followersCount: counters[CounterKey.totalFollowers(sqlActor.id)] ?? 0,
      statusCount: counters[CounterKey.totalStatus(sqlActor.id)] ?? 0,
      lastStatusAt: lastStatus?.createdAt ?? null,
      createdAt: sqlActor.createdAt,
      updatedAt: sqlActor.updatedAt,
      deletionStatus: sqlActor.deletionStatus ?? null,
      deletionScheduledAt: sqlActor.deletionScheduledAt ?? null,
      // Moderation state must reach the cookie/session actor path too, so the
      // OAuthGuard suspend check and the sensitized-forces-sensitive rule fire
      // for browser sessions, not only bearer tokens (which use getActor).
      suspendedAt: sqlActor.suspendedAt ?? null,
      silencedAt: sqlActor.silencedAt ?? null,
      sensitizedAt: sqlActor.sensitizedAt ?? null
    })

    results.push(actor)
  }

  return results
}

export const setDefaultActor = async (
  db: Db,
  { accountId, actorId }: SetDefaultActorParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    // The lock `scheduleOwnedActorDeletion` takes: a profile is made the
    // default or deleted, never both.
    await forUpdate(
      trx,
      trx.selectFrom('accounts').select('id').where('id', '=', accountId)
    ).executeTakeFirst()
    const profile = await trx
      .selectFrom('actors')
      .select('id')
      .where('id', '=', actorId)
      .where('accountId', '=', accountId)
      .where(isLocalActor)
      .where('deletionStatus', 'is', null)
      .executeTakeFirst()
    if (!profile) return false
    await trx
      .updateTable('accounts')
      .set({ defaultActorId: actorId, updatedAt: new Date() })
      .where('id', '=', accountId)
      .execute()
    return true
  })

export const updateAccountName = async (
  db: Db,
  { accountId, name }: UpdateAccountNameParams
): Promise<void> => {
  await db
    .updateTable('accounts')
    .set({ name: name || null, updatedAt: new Date() })
    .where('id', '=', accountId)
    .execute()
}

export const updateAccountImage = async (
  db: Db,
  { accountId, iconUrl }: UpdateAccountImageParams
): Promise<void> => {
  await db
    .updateTable('accounts')
    .set({
      iconUrl: iconUrl || null,
      image: iconUrl || null,
      updatedAt: new Date()
    })
    .where('id', '=', accountId)
    .execute()
}

// The private birth date, read and written on its own. A `selectAll()` row
// carries it, but the domain `Account` parse drops it (`toDomainAccount`), and
// the admin records that keep the raw row serialize fields by name.
export const getAccountBirthDate = async (
  db: Db,
  { accountId }: GetAccountBirthDateParams
): Promise<string | null> => {
  const row = await db
    .selectFrom('accounts')
    .select('birthDate')
    .where('id', '=', accountId)
    .executeTakeFirst()
  return row?.birthDate ?? null
}

export const updateAccountBirthDate = async (
  db: Db,
  { accountId, birthDate }: UpdateAccountBirthDateParams
): Promise<void> => {
  await db
    .updateTable('accounts')
    .set({ birthDate: birthDate || null, updatedAt: new Date() })
    .where('id', '=', accountId)
    .execute()
}
