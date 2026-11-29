import type { Db } from '@/lib/database/kysely'
import type { Database } from '@/lib/database/types'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { mergeHostedBlueskyOwnership } from '@/lib/stub/hostedBlueskyOwnership'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

/**
 * A local profile with a hosted Bluesky account in the merged shape: the
 * Bluesky actor of the DID owns the account and a merge row joins it to the
 * profile. `username` keeps the ids apart between tests.
 */
export const seedMergedBlueskyProfile = async (
  database: Database,
  db: Db,
  { username }: { username: string }
) => {
  const email = `${username}@${TEST_DOMAIN}`
  const accountId = await database.createAccount({
    email,
    username,
    passwordHash: TEST_PASSWORD_HASH,
    domain: TEST_DOMAIN,
    privateKey: `priv-${username}`,
    publicKey: `pub-${username}`
  })
  const actorId = `https://${TEST_DOMAIN}/users/${username}`
  const did = `did:plc:${username
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .padEnd(24, 'm')
    .slice(0, 24)}`
  const handle = `${username}.pds.${TEST_DOMAIN}`.toLowerCase()
  await database.createPdsRepo({
    did,
    actorId,
    domain: TEST_DOMAIN,
    handle,
    signingKey: `v1:key-${username}`,
    signingKeyDid: `did:key:zQ3sh${username}`,
    status: 'active'
  })
  await database.saveBlueskyAccount({
    actorId,
    did,
    handle,
    pdsUrl: `https://pds.${TEST_DOMAIN}`,
    authType: 'hosted',
    domainHandle: false,
    crosspostByDefault: false
  })
  const blueskyActorId = await mergeHostedBlueskyOwnership(database, db, {
    apActorId: actorId,
    did
  })
  return { accountId, email, actorId, did, handle, blueskyActorId }
}

/** A Bluesky post by the merged account, stored as the Home sync stores one. */
export const storeMergedBlueskyPost = async (
  database: Database,
  {
    did,
    blueskyActorId,
    rkey,
    createdAt,
    text = 'A Bluesky post',
    replyToStatusId
  }: {
    did: string
    blueskyActorId: string
    rkey: string
    createdAt: number
    text?: string
    replyToStatusId?: string
  }
) =>
  (await database.upsertBlueskyPost({
    uri: `at://${did}/app.bsky.feed.post/${rkey}`,
    cid: `cid-${rkey}`,
    did,
    rkey,
    actorId: blueskyActorId,
    text: `<p>${text}</p>`,
    createdAt,
    replyToStatusId,
    attachments: []
  }))!.statusId

/**
 * A public post P by the profile, cross-posted to its Bluesky account as
 * `rkey`, and the stored copy Q (dated `copyCreatedAt`, P's time by default).
 */
export const storeMergedPair = async (
  database: Database,
  {
    actorId,
    did,
    blueskyActorId,
    rkey,
    createdAt,
    copyCreatedAt = createdAt,
    text = 'On both networks'
  }: {
    actorId: string
    did: string
    blueskyActorId: string
    rkey: string
    createdAt: number
    copyCreatedAt?: number
    text?: string
  }
) => {
  const postId = `${actorId}/statuses/${rkey}`
  await database.createNote({
    id: postId,
    url: postId,
    actorId,
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    text: `<p>${text}</p>`,
    createdAt
  })
  await database.claimBlueskyCrosspost({ statusId: postId, actorId, did })
  const attemptId = await database.beginBlueskyCrosspostAttempt({
    statusId: postId
  })
  await database.markBlueskyCrosspostPosted({
    statusId: postId,
    attemptId: attemptId!,
    uri: `at://${did}/app.bsky.feed.post/${rkey}`,
    cid: `cid-${rkey}`
  })
  const copyId = await storeMergedBlueskyPost(database, {
    did,
    blueskyActorId,
    rkey,
    createdAt: copyCreatedAt,
    text
  })
  return { postId, copyId }
}

/** Runs `read` with the profile's merge row removed (a split), then puts it back. */
export const withoutBlueskyMerge = async <T>(
  db: Db,
  apActorId: string,
  read: () => Promise<T>
): Promise<T> => {
  const merge = await db
    .selectFrom('bluesky_profile_merges')
    .select(['apActorId', 'blueskyActorId', 'generation'])
    .where('apActorId', '=', apActorId)
    .executeTakeFirstOrThrow()
  await db
    .deleteFrom('bluesky_profile_merges')
    .where('apActorId', '=', apActorId)
    .execute()
  try {
    return await read()
  } finally {
    await db.insertInto('bluesky_profile_merges').values(merge).execute()
  }
}

/**
 * Each state in which a hosted account is not shown to a signed-out visitor
 * (decision 3; isHostedBlueskyActorPublic), named as the tests title them.
 */
export const HOSTED_BLUESKY_OFF_STATES = [
  'turned off',
  'on a domain whose PDS is off',
  'suspended',
  'disabled',
  'unapproved',
  'unconfirmed',
  'being deleted',
  'moved out',
  'merge row gone'
] as const
export type HostedBlueskyOffState = (typeof HOSTED_BLUESKY_OFF_STATES)[number]

/** Runs `read` with the merged account put in `state`, then restores it. */
export const withHostedBlueskyState = async <T>(
  db: Db,
  {
    actorId,
    accountId,
    did
  }: { actorId: string; accountId: string; did: string },
  state: HostedBlueskyOffState,
  read: () => Promise<T>
): Promise<T> => {
  if (state === 'merge row gone') return withoutBlueskyMerge(db, actorId, read)
  if (state === 'on a domain whose PDS is off') {
    const { domain } = await db
      .selectFrom('pds_repos')
      .select('domain')
      .where('did', '=', did)
      .executeTakeFirstOrThrow()
    const restore = setHostedBlueskyPds({ [domain]: false })
    try {
      return await read()
    } finally {
      restore()
    }
  }
  const [repo, account, profile] = await Promise.all([
    db
      .selectFrom('pds_repos')
      .select(['status', 'plcOperation'])
      .where('did', '=', did)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('accounts')
      .select(['disabledAt', 'approvedAt', 'verificationCode', 'emailVerified'])
      .where('id', '=', accountId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('actors')
      .select(['suspendedAt', 'deletionStatus'])
      .where('id', '=', actorId)
      .executeTakeFirstOrThrow()
  ])
  const now = new Date()
  if (state === 'turned off' || state === 'moved out') {
    await db
      .updateTable('pds_repos')
      .set({
        status: 'deactivated',
        ...(state === 'moved out'
          ? {
              plcOperation: JSON.stringify({
                services: {
                  atproto_pds: { endpoint: 'https://pds.example.net' }
                }
              })
            }
          : {})
      })
      .where('did', '=', did)
      .execute()
  } else if (state === 'suspended' || state === 'being deleted') {
    await db
      .updateTable('actors')
      .set(
        state === 'suspended'
          ? { suspendedAt: now }
          : { deletionStatus: 'scheduled' }
      )
      .where('id', '=', actorId)
      .execute()
  } else {
    await db
      .updateTable('accounts')
      .set(
        state === 'disabled'
          ? { disabledAt: now }
          : state === 'unapproved'
            ? { approvedAt: null }
            : { verificationCode: 'pending-code', emailVerified: false }
      )
      .where('id', '=', accountId)
      .execute()
  }
  try {
    return await read()
  } finally {
    await db.updateTable('pds_repos').set(repo).where('did', '=', did).execute()
    const asDate = (value: number | null) =>
      value === null ? null : new Date(value)
    await db
      .updateTable('accounts')
      .set({
        disabledAt: asDate(account.disabledAt),
        approvedAt: asDate(account.approvedAt),
        verificationCode: account.verificationCode,
        emailVerified: account.emailVerified
      })
      .where('id', '=', accountId)
      .execute()
    await db
      .updateTable('actors')
      .set({
        suspendedAt: asDate(profile.suspendedAt),
        deletionStatus: profile.deletionStatus
      })
      .where('id', '=', actorId)
      .execute()
  }
}

/**
 * Sets the embedded PDS config (`ACTIVITIES_BLUESKY_PDS`) to these domains, on
 * or off, and returns the function that puts the previous value back. A hosted
 * account is shown to a signed-out visitor only on a domain whose PDS is on.
 */
export const setHostedBlueskyPds = (domains: Record<string, boolean>) => {
  const previous = process.env.ACTIVITIES_BLUESKY_PDS
  process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify(
    Object.fromEntries(
      Object.entries(domains).map(([domain, enabled]) => [
        domain,
        { enabled, hostname: `pds.${domain}` }
      ])
    )
  )
  return () => {
    if (previous === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = previous
  }
}
