import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  BLUESKY_POST_RETENTION_MS,
  pruneOldBlueskyPosts,
  resetBlueskyPruneCursor
} from '@/lib/services/bluesky/prune'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { NotificationType } from '@/lib/types/database/operations'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

const DAY = 24 * 60 * 60 * 1000

// The prune of old Bluesky posts nothing here uses (bluesky/prune.ts).
describe('pruning old Bluesky posts', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const now = Date.now()
  const old = now - BLUESKY_POST_RETENTION_MS - DAY
  const meId = `https://${TEST_DOMAIN}/users/pruneme`
  const myDid = 'did:plc:prunemeqqqqqqqqqqqqqqqqq'
  const aliceDid = 'did:plc:prunealiceqqqqqqqqqqqqqq'
  const bobDid = 'did:plc:prunebobqqqqqqqqqqqqqqqq'
  let rkeys = 0

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `pruneme@${TEST_DOMAIN}`,
      username: 'pruneme',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-pruneme',
      publicKey: 'pub-pruneme'
    })
    await database.saveBlueskyAccount({
      actorId: meId,
      did: myDid,
      handle: 'pruneme.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    resetBlueskyPruneCursor()
  })

  // A stored Bluesky post by `did`, posted and stored at `at` (old by
  // default), replying to `reply`.
  const post = async (
    did: string,
    {
      at = old,
      storedAt = at,
      reply
    }: { at?: number; storedAt?: number; reply?: string } = {}
  ) => {
    const rkey = `3kprune${String(++rkeys).padStart(4, '0')}`
    const actorId = (await database.upsertBlueskyActor({
      did,
      handle: `${did.slice(8, 16)}.bsky.social`
    })) as string
    const stored = await database.upsertBlueskyPost({
      uri: `at://${did}/app.bsky.feed.post/${rkey}`,
      cid: `cid-${rkey}`,
      did,
      rkey,
      actorId,
      text: '<p>A post</p>',
      createdAt: at,
      replyToStatusId: reply,
      attachments: []
    })
    await db
      .updateTable('bluesky_records')
      .set({ createdAt: new Date(storedAt) })
      .where('statusId', '=', stored!.statusId)
      .execute()
    return stored!.statusId
  }

  const localReply = async (reply: string) => {
    const id = `${meId}/statuses/reply-${++rkeys}`
    await database.createNote({
      id,
      url: id,
      actorId: meId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A reply',
      reply
    })
    return id
  }

  const exists = async (statusId: string) =>
    Boolean(
      await db
        .selectFrom('statuses')
        .select('id')
        .where('id', '=', statusId)
        .executeTakeFirst()
    )
  const recordExists = async (statusId: string) =>
    Boolean(
      await db
        .selectFrom('bluesky_records')
        .select('statusId')
        .where('statusId', '=', statusId)
        .executeTakeFirst()
    )

  it('deletes an old post nothing uses, with its record and the reposts of it', async () => {
    const unused = await post(aliceDid)
    const repostId = `${unused}/repost/bob`
    await database.createAnnounce({
      id: repostId,
      actorId: (await database.upsertBlueskyActor({
        did: bobDid,
        handle: 'bob.bsky.social'
      })) as string,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: unused
    })

    expect(await pruneOldBlueskyPosts(database, now)).toBeGreaterThanOrEqual(1)

    expect(await exists(unused)).toBe(false)
    expect(await recordExists(unused)).toBe(false)
    expect(await exists(repostId)).toBe(false)
  })

  it('keeps a post posted or stored within the last 30 days', async () => {
    const recent = await post(aliceDid, { at: now - DAY })
    const storedRecently = await post(aliceDid, { storedAt: now - DAY })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(recent)).toBe(true)
    expect(await exists(storedRecently)).toBe(true)
  })

  it('keeps the posts of a linked account', async () => {
    const mine = await post(myDid)

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(mine)).toBe(true)
  })

  it('keeps a post liked, saved, boosted, pinned or in a notification here', async () => {
    const liked = await post(aliceDid)
    await database.createLike({ actorId: meId, statusId: liked })
    const saved = await post(aliceDid)
    await database.createBookmark({ actorId: meId, statusId: saved })
    const boosted = await post(aliceDid)
    await database.createAnnounce({
      id: `${meId}/statuses/boost-${++rkeys}`,
      actorId: meId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: boosted
    })
    const notified = await post(aliceDid)
    await database.createNotification({
      actorId: meId,
      type: NotificationType.enum.mention,
      sourceActorId: blueskyActorId(aliceDid),
      statusId: notified
    })

    await pruneOldBlueskyPosts(database, now)

    for (const statusId of [liked, saved, boosted, notified]) {
      expect(await exists(statusId)).toBe(true)
    }
  })

  it('keeps every post of a thread someone here replied in', async () => {
    const root = await post(aliceDid)
    const sibling = await post(bobDid, { reply: root })
    const below = await post(aliceDid, { reply: sibling })
    await localReply(root)

    await pruneOldBlueskyPosts(database, now)

    for (const statusId of [root, sibling, below]) {
      expect(await exists(statusId)).toBe(true)
    }
  })

  it('keeps a thread whose root is not stored when someone here replied to that root', async () => {
    const missingRoot = blueskyPostId(aliceDid, '3kmissingroot')
    const reply = await post(bobDid, { reply: missingRoot })
    await localReply(missingRoot)

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(reply)).toBe(true)
  })

  it('keeps Bluesky replies to a post from here, and to a linked account', async () => {
    const localPost = `${meId}/statuses/root-${++rkeys}`
    await database.createNote({
      id: localPost,
      url: localPost,
      actorId: meId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A post'
    })
    const toLocal = await post(aliceDid, { reply: localPost })
    const mine = await post(myDid)
    const toMine = await post(bobDid, { reply: mine })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(toLocal)).toBe(true)
    expect(await exists(toMine)).toBe(true)
  })

  it('deletes a whole thread nobody here took part in', async () => {
    const root = await post(aliceDid)
    const reply = await post(bobDid, { reply: root })
    const deeper = await post(aliceDid, { reply })

    await pruneOldBlueskyPosts(database, now)

    for (const statusId of [root, reply, deeper]) {
      expect(await exists(statusId)).toBe(false)
    }
  })

  it('does not delete a post that became used after it was picked', async () => {
    const unused = await post(aliceDid)
    const [candidate] = (
      await database.getUnreferencedBlueskyPosts({
        before: now - BLUESKY_POST_RETENTION_MS,
        limit: 1000
      })
    ).filter((row) => row.statusId === unused)
    expect(candidate).toBeDefined()
    await database.createLike({ actorId: meId, statusId: unused })

    expect(
      await database.deleteUnreferencedBlueskyPosts({
        statusIds: [unused],
        before: now - BLUESKY_POST_RETENTION_MS
      })
    ).toBe(0)
    expect(await exists(unused)).toBe(true)
  })

  it('pages past kept posts, so they do not hold back the ones after them', async () => {
    // Kept by the thread rule, so they stay candidates on every pass.
    for (let index = 0; index < 3; index++) {
      await localReply(await post(aliceDid, { storedAt: old + DAY / 8 }))
    }
    const unused = await post(aliceDid, { storedAt: old + DAY / 4 })
    const small = { pageSize: 1, maxPages: 2 }

    await pruneOldBlueskyPosts(database, now, small)
    expect(await exists(unused)).toBe(true)
    for (let sweep = 0; sweep < 50 && (await exists(unused)); sweep++) {
      await pruneOldBlueskyPosts(database, now, small)
    }

    expect(await exists(unused)).toBe(false)
  })
})
