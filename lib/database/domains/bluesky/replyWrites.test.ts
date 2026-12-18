import { STALE_BLUESKY_REPLY_ATTEMPT_MS } from '@/lib/database/domains/bluesky/replyWrites'
import type { BlueskyPostAttachment } from '@/lib/database/domains/bluesky/types'
import { potentiallyReadableStatus } from '@/lib/database/kysely/visibility/potentiallyReadable'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const PARENT_DID = `did:plc:${'b'.repeat(24)}`
const PARENT_RKEY = '3kparent'
const PARENT_URI = `at://${PARENT_DID}/app.bsky.feed.post/${PARENT_RKEY}`
const cid = (letter: string) => `bafyrei${letter.repeat(52)}`
const replyUri = (rkey: string) => `at://${OWN_DID}/app.bsky.feed.post/${rkey}`

let counter = 0
const nextRkey = () => `3kreply${String(++counter).padStart(4, '0')}`

describe('Bluesky reply writes', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let replierId = ''
  let otherId = ''
  let parentStatusId = ''
  const authorId = blueskyActorId(OWN_DID)

  const createAccount = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `privateKey-${username}`,
      publicKey: `publicKey-${username}`
    })
    return `https://${TEST_DOMAIN}/users/${username}`
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    replierId = await createAccount('replier')
    otherId = await createAccount('onlooker')
    await database.upsertBlueskyActor({
      did: OWN_DID,
      handle: 'me.bsky.social'
    })
    const parentActorId = (await database.upsertBlueskyActor({
      did: PARENT_DID,
      handle: 'parent.bsky.social'
    })) as string
    parentStatusId = (await database.upsertBlueskyPost({
      uri: PARENT_URI,
      cid: cid('p'),
      did: PARENT_DID,
      rkey: PARENT_RKEY,
      actorId: parentActorId,
      text: '<p>Parent</p>',
      createdAt: Date.UTC(2026, 11, 1),
      attachments: []
    }))!.statusId
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    await testDb.db.deleteFrom('bluesky_reply_writes').execute()
  })

  const recordFor = (text: string) =>
    JSON.stringify({
      $type: 'app.bsky.feed.post',
      text,
      reply: {
        root: { uri: PARENT_URI, cid: cid('p') },
        parent: { uri: PARENT_URI, cid: cid('p') }
      },
      createdAt: '2026-12-07T00:00:00.000Z'
    })

  const createPending = async ({
    rkey = nextRkey(),
    text = 'Hello Bluesky',
    writerId = replierId,
    idempotency,
    attachments = []
  }: {
    rkey?: string
    text?: string
    writerId?: string
    idempotency?: { actorId: string; key: string; contentHash: string }
    attachments?: BlueskyPostAttachment[]
  } = {}) => {
    const statusId = await database.createPendingBlueskyReply({
      post: {
        uri: replyUri(rkey),
        cid: '',
        did: OWN_DID,
        rkey,
        actorId: authorId,
        text: `<p>${text}</p>`,
        createdAt: Date.UTC(2026, 11, 7),
        replyToStatusId: parentStatusId,
        attachments,
        labels: []
      },
      write: {
        actorId: writerId,
        parentStatusId,
        record: recordFor(text),
        text
      },
      ...(idempotency ? { idempotency } : {})
    })
    return { statusId, rkey }
  }

  const recipientIds = async (statusId: string) =>
    (
      await testDb.db
        .selectFrom('recipients')
        .select('actorId')
        .where('statusId', '=', statusId)
        .execute()
    ).map((row) => row.actorId)

  const isReadableBy = async (statusId: string, viewerId: string) =>
    Boolean(
      await testDb.db
        .selectFrom('statuses')
        .select('statuses.id')
        .where('statuses.id', '=', statusId)
        .where((eb) => potentiallyReadableStatus(testDb.db, eb, viewerId))
        .executeTakeFirst()
    )

  const searchVisibility = async (statusId: string) =>
    (
      await testDb.db
        .selectFrom('search_documents')
        .select('visibility')
        .where('entityType', '=', 'status')
        .where('entityId', '=', statusId)
        .executeTakeFirst()
    )?.visibility

  const setUpdatedAt = (statusId: string, at: number) =>
    testDb.db
      .updateTable('bluesky_reply_writes')
      .set({ updatedAt: new Date(at) })
      .where('statusId', '=', statusId)
      .execute()

  describe('createPendingBlueskyReply', () => {
    it('stores the reply for its author only, with an empty cid and a pending write', async () => {
      const { statusId, rkey } = await createPending({ text: 'First reply' })

      expect(statusId).toBe(blueskyPostId(OWN_DID, rkey))
      const status = await database.getStatus({
        statusId: statusId!,
        withReplies: false
      })
      expect(status).toMatchObject({
        actorId: authorId,
        reply: parentStatusId,
        to: [replierId]
      })
      expect(await recipientIds(statusId!)).toEqual([replierId])
      expect(
        await database.getBlueskyRecordByStatusId({ statusId: statusId! })
      ).toMatchObject({ uri: replyUri(rkey), cid: '' })

      expect(await isReadableBy(statusId!, replierId)).toBe(true)
      expect(await isReadableBy(statusId!, otherId)).toBe(false)

      const write = await database.getBlueskyReplyWrite({
        statusId: statusId!
      })
      expect(write).toMatchObject({
        statusId,
        actorId: replierId,
        did: OWN_DID,
        uri: replyUri(rkey),
        parentStatusId,
        record: recordFor('First reply'),
        text: 'First reply',
        state: 'pending',
        cid: null,
        error: null
      })
      expect(typeof write?.createdAt).toBe('number')
      expect(typeof write?.updatedAt).toBe('number')
    })

    it('records the Idempotency-Key with the stored status', async () => {
      const idempotency = {
        actorId: replierId,
        key: `key-${nextRkey()}`,
        contentHash: 'hash-1'
      }
      const { statusId } = await createPending({ idempotency })

      expect(
        await database.getIdempotencyKey({
          actorId: replierId,
          key: idempotency.key
        })
      ).toMatchObject({ statusId, contentHash: 'hash-1' })
    })

    it('returns null and stores nothing when the post is already stored', async () => {
      const { statusId, rkey } = await createPending({ text: 'Original' })
      const idempotency = {
        actorId: replierId,
        key: `key-${nextRkey()}`,
        contentHash: 'hash-2'
      }

      const again = await createPending({
        rkey,
        text: 'Second try',
        idempotency
      })

      expect(again.statusId).toBeNull()
      const write = await database.getBlueskyReplyWrite({
        statusId: statusId!
      })
      expect(write).toMatchObject({ text: 'Original', state: 'pending' })
      expect(
        await testDb.db
          .selectFrom('bluesky_reply_writes')
          .select('statusId')
          .execute()
      ).toHaveLength(1)
      expect(
        await database.getIdempotencyKey({
          actorId: replierId,
          key: idempotency.key
        })
      ).toBeNull()
    })

    it('returns null and stores nothing for a tombstoned uri', async () => {
      const rkey = nextRkey()
      await database.deleteBlueskyNativeCopy({ uri: replyUri(rkey) })

      const { statusId } = await createPending({ rkey })

      expect(statusId).toBeNull()
      expect(
        await database.getStatus({
          statusId: blueskyPostId(OWN_DID, rkey),
          withReplies: false
        })
      ).toBeNull()
      expect(
        await database.getBlueskyReplyWrite({
          statusId: blueskyPostId(OWN_DID, rkey)
        })
      ).toBeNull()
    })
  })

  describe('attempts', () => {
    it('lets one attempt hold a write at a time and releases it back to pending', async () => {
      const { statusId } = await createPending()
      const id = statusId!

      const first = await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      })
      expect(first).toEqual(expect.any(String))
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'posting' })
      expect(
        await database.beginBlueskyReplyWriteAttempt({ statusId: id })
      ).toBeNull()

      // Another attempt's id releases nothing.
      expect(
        await database.releaseBlueskyReplyWriteAttempt({
          statusId: id,
          attemptId: 'not-the-attempt'
        })
      ).toBe(false)
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'posting' })

      expect(
        await database.releaseBlueskyReplyWriteAttempt({
          statusId: id,
          attemptId: first!
        })
      ).toBe(true)
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'pending' })
      // Released once: the same id cannot release again.
      expect(
        await database.releaseBlueskyReplyWriteAttempt({
          statusId: id,
          attemptId: first!
        })
      ).toBe(false)

      const second = await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      })
      expect(second).toEqual(expect.any(String))
      expect(second).not.toBe(first)
    })

    it('lets a stale posting write be claimed again, fencing the old attempt out', async () => {
      const { statusId } = await createPending()
      const id = statusId!
      const stale = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      // Not stale yet just inside the window.
      await setUpdatedAt(
        id,
        Date.now() - STALE_BLUESKY_REPLY_ATTEMPT_MS + 30_000
      )
      expect(
        await database.beginBlueskyReplyWriteAttempt({ statusId: id })
      ).toBeNull()

      await setUpdatedAt(id, Date.now() - STALE_BLUESKY_REPLY_ATTEMPT_MS - 1000)
      const fresh = await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      })
      expect(fresh).toEqual(expect.any(String))
      expect(fresh).not.toBe(stale)

      // The cut-off attempt can no longer touch the row.
      expect(
        await database.releaseBlueskyReplyWriteAttempt({
          statusId: id,
          attemptId: stale
        })
      ).toBe(false)
      expect(
        await database.markBlueskyReplyWritePosted({
          statusId: id,
          attemptId: stale,
          cid: cid('x')
        })
      ).toBe(false)
      expect(
        await database.failBlueskyReplyWrite({
          statusId: id,
          attemptId: stale,
          error: 'stale'
        })
      ).toBe(false)
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'posting', cid: null, error: null })
    })

    it('never claims a posted or failed write, nor a missing one', async () => {
      const posted = (await createPending()).statusId!
      const postedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: posted
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: posted,
        attemptId: postedAttempt,
        cid: cid('d')
      })
      const failed = (await createPending()).statusId!
      const failedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: failed
      }))!
      await database.failBlueskyReplyWrite({
        statusId: failed,
        attemptId: failedAttempt,
        error: 'Refused'
      })
      // Even long after: only posting rows go stale.
      await setUpdatedAt(posted, Date.now() - 24 * 60 * 60 * 1000)
      await setUpdatedAt(failed, Date.now() - 24 * 60 * 60 * 1000)

      for (const statusId of [posted, failed, 'missing-status']) {
        expect(
          await database.beginBlueskyReplyWriteAttempt({ statusId })
        ).toBeNull()
      }
    })
  })

  describe('markBlueskyReplyWritePosted', () => {
    it('records the cid on the write and the stored copy and makes the reply public', async () => {
      const { statusId } = await createPending({ text: 'Going public' })
      const id = statusId!
      expect(await searchVisibility(id)).not.toBe('public')
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      expect(
        await database.markBlueskyReplyWritePosted({
          statusId: id,
          attemptId,
          cid: cid('c')
        })
      ).toBe(true)

      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'posted', cid: cid('c'), error: null })
      expect(
        await database.getBlueskyRecordByStatusId({ statusId: id })
      ).toMatchObject({ cid: cid('c') })
      expect(await recipientIds(id)).toEqual([ACTIVITY_STREAM_PUBLIC])
      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).toMatchObject({ to: [ACTIVITY_STREAM_PUBLIC], cc: [] })
      expect(await isReadableBy(id, otherId)).toBe(true)
      expect(await searchVisibility(id)).toBe('public')

      // Done once: a second mark with the same attempt changes nothing.
      expect(
        await database.markBlueskyReplyWritePosted({
          statusId: id,
          attemptId,
          cid: cid('e')
        })
      ).toBe(false)
      expect(
        await database.getBlueskyRecordByStatusId({ statusId: id })
      ).toMatchObject({ cid: cid('c') })
    })

    it('keeps only the first images when Bluesky took fewer, each still linked to its media', async () => {
      const images = Array.from({ length: 6 }, (_, index) => ({
        mediaId: `${index + 1}`,
        url: `https://${TEST_DOMAIN}/api/v1/files/image-${index + 1}.png`,
        mediaType: 'image/png',
        description: `Image ${index + 1}`
      }))
      const { statusId } = await createPending({
        text: 'Six images',
        attachments: images
      })
      const id = statusId!
      const stored = () =>
        testDb.db
          .selectFrom('attachments')
          .select(['url', 'mediaId'])
          .where('statusId', '=', id)
          .orderBy('createdAt')
          .execute()
      expect((await stored()).map((row) => Number(row.mediaId))).toEqual([
        1, 2, 3, 4, 5, 6
      ])
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      expect(
        await database.markBlueskyReplyWritePosted({
          statusId: id,
          attemptId,
          cid: cid('g'),
          imageCount: 4
        })
      ).toBe(true)

      expect(
        (await stored()).map((row) => ({
          url: row.url,
          mediaId: Number(row.mediaId)
        }))
      ).toEqual(
        images.slice(0, 4).map((image) => ({
          url: image.url,
          mediaId: Number(image.mediaId)
        }))
      )
    })

    it("dates the author's last post once the reply is public, never earlier", async () => {
      const lastStatusAt = async () =>
        (
          await testDb.db
            .selectFrom('actors')
            .select('lastStatusAt')
            .where('id', '=', authorId)
            .executeTakeFirstOrThrow()
        ).lastStatusAt
      const later = Date.UTC(2026, 11, 8)
      await testDb.db
        .updateTable('actors')
        .set({ lastStatusAt: null })
        .where('id', '=', authorId)
        .execute()
      const { statusId } = await createPending({ text: 'Dated' })
      const id = statusId!
      expect(await lastStatusAt()).toBeNull()
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      await database.markBlueskyReplyWritePosted({
        statusId: id,
        attemptId,
        cid: cid('d')
      })

      expect(await lastStatusAt()).toBe(Date.UTC(2026, 11, 7))

      // A newer last post stays.
      await testDb.db
        .updateTable('actors')
        .set({ lastStatusAt: new Date(later) })
        .where('id', '=', authorId)
        .execute()
      const second = (await createPending({ text: 'Older' })).statusId!
      const secondAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: second
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: second,
        attemptId: secondAttempt,
        cid: cid('f')
      })
      expect(await lastStatusAt()).toBe(later)
    })

    it('keeps a cid the stored copy already has', async () => {
      const { statusId } = await createPending()
      const id = statusId!
      // An AppView refresh stored the record's cid first.
      await testDb.db
        .updateTable('bluesky_records')
        .set({ cid: cid('v') })
        .where('statusId', '=', id)
        .execute()
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      await database.markBlueskyReplyWritePosted({
        statusId: id,
        attemptId,
        cid: cid('c')
      })

      expect(
        await database.getBlueskyRecordByStatusId({ statusId: id })
      ).toMatchObject({ cid: cid('v') })
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ cid: cid('c') })
    })

    it('does nothing for a write that is not claimed by that attempt', async () => {
      const { statusId } = await createPending()
      const id = statusId!

      expect(
        await database.markBlueskyReplyWritePosted({
          statusId: id,
          attemptId: 'never-claimed',
          cid: cid('c')
        })
      ).toBe(false)
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'pending', cid: null })
      expect(await recipientIds(id)).toEqual([replierId])
    })
  })

  describe('failBlueskyReplyWrite', () => {
    it('removes the reply and keeps its write as failed with the error', async () => {
      const { statusId } = await createPending({ text: 'Refused reply' })
      const id = statusId!
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!

      expect(
        await database.failBlueskyReplyWrite({
          statusId: id,
          attemptId,
          error: 'Bluesky did not accept the reply.'
        })
      ).toBe(true)

      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).toBeNull()
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({
        state: 'failed',
        error: 'Bluesky did not accept the reply.',
        text: 'Refused reply',
        parentStatusId
      })
      // The parent it answered is untouched.
      expect(
        await database.getStatus({
          statusId: parentStatusId,
          withReplies: false
        })
      ).not.toBeNull()
    })

    it('does nothing with another attempt id', async () => {
      const { statusId } = await createPending()
      const id = statusId!
      await database.beginBlueskyReplyWriteAttempt({ statusId: id })

      expect(
        await database.failBlueskyReplyWrite({
          statusId: id,
          attemptId: 'someone-else',
          error: 'nope'
        })
      ).toBe(false)

      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).not.toBeNull()
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'posting', error: null })
    })

    it('does nothing to a pending write that no attempt holds', async () => {
      const { statusId } = await createPending()
      const id = statusId!

      expect(
        await database.failBlueskyReplyWrite({
          statusId: id,
          attemptId: 'unclaimed',
          error: 'nope'
        })
      ).toBe(false)
      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'pending' })
    })
  })

  describe('deleteStatus', () => {
    it('removes the write of a pending, posting or posted reply with its status', async () => {
      const pending = (await createPending()).statusId!
      const posting = (await createPending()).statusId!
      await database.beginBlueskyReplyWriteAttempt({ statusId: posting })
      const posted = (await createPending()).statusId!
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: posted
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: posted,
        attemptId,
        cid: cid('c')
      })

      for (const statusId of [pending, posting, posted]) {
        await database.deleteStatus({ statusId, actorId: authorId })
        expect(await database.getBlueskyReplyWrite({ statusId })).toBeNull()
        expect(
          await database.getStatus({ statusId, withReplies: false })
        ).toBeNull()
      }
    })

    it('keeps a failed write, which holds its notification text', async () => {
      const { statusId } = await createPending({ text: 'Keep me' })
      const id = statusId!
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!
      await database.failBlueskyReplyWrite({
        statusId: id,
        attemptId,
        error: 'Refused'
      })

      // A later delete of the same id (a re-stored copy, or a repeat) leaves
      // the failed row alone.
      await database.deleteStatus({ statusId: id, actorId: authorId })

      expect(
        await database.getBlueskyReplyWrite({ statusId: id })
      ).toMatchObject({ state: 'failed', text: 'Keep me' })
    })
  })

  describe('deleteActorData', () => {
    it('removes, and tombstones, the replies its actor was still writing', async () => {
      const leaverId = await createAccount('leaver')
      const { statusId, rkey } = await createPending({ writerId: leaverId })
      const id = statusId!

      await database.deleteActorData({ actorId: leaverId })

      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).toBeNull()
      expect(await database.getBlueskyReplyWrite({ statusId: id })).toBeNull()
      expect(
        await database.isBlueskyRecordTombstoned({ uri: replyUri(rkey) })
      ).toBe(true)
    })

    it('keeps the copy of a reply already posted whose write row was left behind', async () => {
      const keeperId = await createAccount('keeper')
      const { statusId, rkey } = await createPending({ writerId: keeperId })
      const id = statusId!
      const attemptId = (await database.beginBlueskyReplyWriteAttempt({
        statusId: id
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: id,
        attemptId,
        cid: cid('c')
      })

      await database.deleteActorData({ actorId: keeperId })

      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).not.toBeNull()
      expect(
        await database.isBlueskyRecordTombstoned({ uri: replyUri(rkey) })
      ).toBe(false)
    })
  })

  describe('getStaleBlueskyReplyWrites', () => {
    it('lists unfinished writes not changed since the cut-off, oldest first', async () => {
      const now = Date.now()
      const oldPending = (await createPending()).statusId!
      const olderPosting = (await createPending()).statusId!
      await database.beginBlueskyReplyWriteAttempt({ statusId: olderPosting })
      const freshPending = (await createPending()).statusId!
      const oldPosted = (await createPending()).statusId!
      const postedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: oldPosted
      }))!
      await database.markBlueskyReplyWritePosted({
        statusId: oldPosted,
        attemptId: postedAttempt,
        cid: cid('c')
      })
      const oldFailed = (await createPending()).statusId!
      const failedAttempt = (await database.beginBlueskyReplyWriteAttempt({
        statusId: oldFailed
      }))!
      await database.failBlueskyReplyWrite({
        statusId: oldFailed,
        attemptId: failedAttempt,
        error: 'Refused'
      })

      await setUpdatedAt(oldPending, now - 10 * 60 * 1000)
      await setUpdatedAt(olderPosting, now - 20 * 60 * 1000)
      await setUpdatedAt(freshPending, now - 1000)
      await setUpdatedAt(oldPosted, now - 30 * 60 * 1000)
      await setUpdatedAt(oldFailed, now - 30 * 60 * 1000)

      const stale = await database.getStaleBlueskyReplyWrites({
        updatedBefore: now - 5 * 60 * 1000
      })
      expect(stale.map((write) => [write.statusId, write.state])).toEqual([
        [olderPosting, 'posting'],
        [oldPending, 'pending']
      ])

      expect(
        await database.getStaleBlueskyReplyWrites({
          updatedBefore: now - 5 * 60 * 1000,
          limit: 1
        })
      ).toHaveLength(1)
    })
  })

  describe('touchBlueskyReplyWrite', () => {
    it('bumps a pending write only', async () => {
      const now = Date.now()
      const pending = (await createPending()).statusId!
      const posting = (await createPending()).statusId!
      await database.beginBlueskyReplyWriteAttempt({ statusId: posting })
      await setUpdatedAt(pending, now - 60 * 60 * 1000)
      await setUpdatedAt(posting, now - 60 * 60 * 1000)

      await database.touchBlueskyReplyWrite({ statusId: pending })
      await database.touchBlueskyReplyWrite({ statusId: posting })

      expect(
        (await database.getBlueskyReplyWrite({ statusId: pending }))!.updatedAt
      ).toBeGreaterThan(now - 60 * 1000)
      expect(
        (await database.getBlueskyReplyWrite({ statusId: posting }))!.updatedAt
      ).toBeLessThan(now - 59 * 60 * 1000)
    })
  })

  describe('deleteBlueskyReplyWrite', () => {
    it('deletes the write row and leaves the status', async () => {
      const { statusId } = await createPending()
      const id = statusId!

      await database.deleteBlueskyReplyWrite({ statusId: id })

      expect(await database.getBlueskyReplyWrite({ statusId: id })).toBeNull()
      expect(
        await database.getStatus({ statusId: id, withReplies: false })
      ).not.toBeNull()
    })
  })

  describe('pruneBlueskyReplyWrites', () => {
    it('deletes only finished writes last changed before the cut-off', async () => {
      const now = Date.now()
      const finish = async (outcome: 'posted' | 'failed') => {
        const id = (await createPending()).statusId!
        const attemptId = (await database.beginBlueskyReplyWriteAttempt({
          statusId: id
        }))!
        if (outcome === 'posted') {
          await database.markBlueskyReplyWritePosted({
            statusId: id,
            attemptId,
            cid: cid('c')
          })
        } else {
          await database.failBlueskyReplyWrite({
            statusId: id,
            attemptId,
            error: 'Refused'
          })
        }
        return id
      }
      const oldPosted = await finish('posted')
      const oldFailed = await finish('failed')
      const recentFailed = await finish('failed')
      const oldPending = (await createPending()).statusId!
      const oldPosting = (await createPending()).statusId!
      await database.beginBlueskyReplyWriteAttempt({ statusId: oldPosting })
      const old = now - 40 * 24 * 60 * 60 * 1000
      for (const id of [oldPosted, oldFailed, oldPending, oldPosting]) {
        await setUpdatedAt(id, old)
      }

      expect(
        await database.pruneBlueskyReplyWrites({
          olderThan: now - 30 * 24 * 60 * 60 * 1000
        })
      ).toBe(2)

      expect(
        await database.getBlueskyReplyWrite({ statusId: oldPosted })
      ).toBeNull()
      expect(
        await database.getBlueskyReplyWrite({ statusId: oldFailed })
      ).toBeNull()
      for (const id of [recentFailed, oldPending, oldPosting]) {
        expect(
          await database.getBlueskyReplyWrite({ statusId: id })
        ).not.toBeNull()
      }
    })
  })
})
