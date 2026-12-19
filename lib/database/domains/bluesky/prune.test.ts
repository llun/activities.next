import { sql } from 'kysely'

import { getDialectName } from '@/lib/database/kysely/dialect'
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

  // Gives the records of `statusIds` the column's own CURRENT_TIMESTAMP form,
  // 40 days back, in one statement (so they share it to the microsecond on
  // PostgreSQL): what a record stored without an explicit createdAt holds.
  const stampAsDefault = async (statusIds: string[]) => {
    await db
      .updateTable('bluesky_records')
      .set({
        createdAt:
          getDialectName(db) === 'sqlite'
            ? sql`datetime('now', '-40 days')`
            : sql`CURRENT_TIMESTAMP - interval '40 days'`
      })
      .where('statusId', 'in', statusIds)
      .execute()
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

  it('keeps an old post a load meets again, such as a repost into Home', async () => {
    const seen = await post(aliceDid)
    // Stored again by a Home, thread or notification load today.
    const record = await db
      .selectFrom('bluesky_records')
      .select(['uri', 'cid'])
      .where('statusId', '=', seen)
      .executeTakeFirstOrThrow()
    const rkey = record.uri.split('/').pop() as string
    await database.upsertBlueskyPost({
      uri: record.uri,
      cid: record.cid,
      did: aliceDid,
      rkey,
      actorId: blueskyActorId(aliceDid),
      text: '<p>A post</p>',
      createdAt: old,
      attachments: []
    })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(seen)).toBe(true)
  })

  it('moves the stored time of a post met again at most once a day', async () => {
    const seen = await post(aliceDid, { storedAt: now - DAY / 2 })
    const record = await db
      .selectFrom('bluesky_records')
      .select(['uri', 'cid'])
      .where('statusId', '=', seen)
      .executeTakeFirstOrThrow()
    await database.upsertBlueskyPost({
      uri: record.uri,
      cid: record.cid,
      did: aliceDid,
      rkey: record.uri.split('/').pop() as string,
      actorId: blueskyActorId(aliceDid),
      text: '<p>A post</p>',
      createdAt: old,
      attachments: []
    })

    const stored = await database.getBlueskyRecordByUri({ uri: record.uri })
    expect(stored?.createdAt).toBe(now - DAY / 2)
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

  it('keeps a post pinned, reacted to, muted or quoted here', async () => {
    const pinned = await post(aliceDid)
    await db
      .insertInto('status_pins')
      .values({ actorId: meId, statusId: pinned })
      .execute()
    const reacted = await post(aliceDid)
    await db
      .insertInto('status_reactions')
      .values({ actorId: meId, statusId: reacted, name: '👍' })
      .execute()
    const muted = await post(aliceDid)
    await db
      .insertInto('status_mutes')
      .values({ actorId: meId, statusId: muted })
      .execute()
    const quoted = await post(aliceDid)
    await db
      .insertInto('status_quotes')
      .values({
        statusId: `${meId}/statuses/quote-${++rkeys}`,
        quotedStatusId: quoted,
        state: 'accepted'
      })
      .execute()

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(pinned)).toBe(true)
    expect(await exists(reacted)).toBe(true)
    expect(await exists(muted)).toBe(true)
    expect(await exists(quoted)).toBe(true)
  })

  it('keeps a post a linked account liked or reposted on Bluesky', async () => {
    const interacted = await post(aliceDid)
    await db
      .insertInto('bluesky_interactions')
      .values({
        actorId: meId,
        statusId: interacted,
        kind: 'like',
        uri: `at://${myDid}/app.bsky.feed.like/3kprunelike${++rkeys}`
      })
      .execute()
    const reposted = await post(aliceDid)
    await database.createAnnounce({
      id: `${reposted}/repost/me`,
      actorId: blueskyActorId(myDid),
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: reposted
    })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(interacted)).toBe(true)
    expect(await exists(reposted)).toBe(true)
  })

  it('keeps a post with a reply to it, or its own copy, still being written', async () => {
    const parent = await post(aliceDid)
    const written = await post(aliceDid)
    for (const [statusId, parentStatusId] of [
      [`${meId}/statuses/pending-${++rkeys}`, parent],
      [written, `${meId}/statuses/elsewhere-${++rkeys}`]
    ]) {
      await db
        .insertInto('bluesky_reply_writes')
        .values({
          statusId,
          actorId: meId,
          did: myDid,
          uri: `at://${myDid}/app.bsky.feed.post/3kprunewrite${++rkeys}`,
          parentStatusId,
          record: '{}',
          text: 'A reply',
          state: 'pending'
        })
        .execute()
    }

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(parent)).toBe(true)
    expect(await exists(written)).toBe(true)
  })

  it('keeps a thread a linked account replied in below its root', async () => {
    const root = await post(aliceDid)
    const reply = await post(bobDid, { reply: root })
    await post(myDid, { reply })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(root)).toBe(true)
    expect(await exists(reply)).toBe(true)
  })

  it('keeps a thread deeper than the walk goes', async () => {
    const chain = [await post(aliceDid)]
    for (let depth = 0; depth < 110; depth++) {
      chain.push(await post(bobDid, { reply: chain[chain.length - 1] }))
    }

    await pruneOldBlueskyPosts(database, now, { pageSize: 500, maxPages: 5 })

    expect(await exists(chain[0])).toBe(true)
    expect(await exists(chain[chain.length - 1])).toBe(true)
  })

  it('prunes an old post whose record holds the column default timestamp', async () => {
    const unused = await post(aliceDid)
    await stampAsDefault([unused])

    await pruneOldBlueskyPosts(database, now, { pageSize: 500, maxPages: 5 })

    expect(await exists(unused)).toBe(false)
  })

  it('pages past kept posts stored at the same default timestamp', async () => {
    const kept: string[] = []
    for (let index = 0; index < 3; index++) {
      const statusId = await post(aliceDid)
      await localReply(statusId)
      kept.push(statusId)
    }
    // Stored last, so it sorts after the kept ones at the same time.
    const unused = await post(aliceDid)
    await stampAsDefault([...kept, unused])
    const small = { pageSize: 1, maxPages: 2 }

    for (let sweep = 0; sweep < 50 && (await exists(unused)); sweep++) {
      await pruneOldBlueskyPosts(database, now, small)
    }

    expect(await exists(unused)).toBe(false)
  })

  it('starts over from the oldest once a pass reaches the end', async () => {
    // Long before every other test's posts, so only these are candidates.
    const base = now - 2000 * DAY
    const sweepAt = base + BLUESKY_POST_RETENTION_MS + 10 * DAY
    await localReply(await post(aliceDid, { at: base + 2 * DAY }))
    const small = { pageSize: 1, maxPages: 5 }
    await pruneOldBlueskyPosts(database, sweepAt, small)
    // Older than the kept post the pass ended on.
    const unused = await post(aliceDid, { at: base })

    await pruneOldBlueskyPosts(database, sweepAt, small)

    expect(await exists(unused)).toBe(false)
  })

  it('keeps a post in a report no moderator has acted on yet', async () => {
    const reported = await post(aliceDid)
    const settled = await post(aliceDid)
    await database.createReport({
      actorId: meId,
      targetActorId: blueskyActorId(aliceDid),
      statusIds: [reported]
    })
    const done = await database.createReport({
      actorId: meId,
      targetActorId: blueskyActorId(aliceDid),
      statusIds: [settled]
    })
    await db
      .updateTable('reports')
      .set({ actionTaken: true })
      .where('id', '=', done.id)
      .execute()

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(reported)).toBe(true)
    expect(await exists(settled)).toBe(false)
  })

  it('keeps a reply to a post of a linked account that is not stored here', async () => {
    const reply = await post(aliceDid, {
      reply: blueskyPostId(myDid, '3knotstoredmine')
    })

    await pruneOldBlueskyPosts(database, now)

    expect(await exists(reply)).toBe(true)
  })

  it('checks the thread rule again when it deletes', async () => {
    const root = await post(aliceDid)
    const [candidate] = (
      await database.getUnreferencedBlueskyPosts({
        before: now - BLUESKY_POST_RETENTION_MS,
        limit: 1000
      })
    ).filter((row) => row.statusId === root)
    expect(candidate).toBeDefined()
    // Someone here replies after the post was judged outside their threads.
    await localReply(root)

    expect(
      await database.deleteUnreferencedBlueskyPosts({
        statusIds: [root],
        before: now - BLUESKY_POST_RETENTION_MS
      })
    ).toBe(0)
    expect(await exists(root)).toBe(true)
  })
})
