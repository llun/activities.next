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
