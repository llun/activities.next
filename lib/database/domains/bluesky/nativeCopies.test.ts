import type { KyselyPlugin, RootOperationNode } from 'kysely'

import { deleteActorData } from '@/lib/database/domains/actor/deletion'
import {
  alignBlueskyCopyWithRepo,
  deleteBlueskyNativeCopiesByUris,
  deleteBlueskyNativeCopy
} from '@/lib/database/domains/bluesky/nativeCopies'
import {
  lockBlueskyRecord,
  upsertBlueskyPost
} from '@/lib/database/domains/bluesky/queries'
import { getCounterValue } from '@/lib/database/kysely/counter'
import { getDialectName } from '@/lib/database/kysely/dialect'
import { SQLITE_MAX_BINDINGS } from '@/lib/database/kysely/inList'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { CounterKey } from '@/lib/database/utils/counter'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// Pairs of a fediverse post and its Bluesky copy, and the tombstone a removed
// copy leaves (nativeCopies.ts).
describe('Bluesky native copies', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  const didOf = (name: string) =>
    `did:plc:${name
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'q')
      .slice(0, 24)}`

  const createProfile = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return `https://${TEST_DOMAIN}/users/${username}`
  }

  // A profile with a hosted Bluesky account: the repo is owned by the DID's
  // Bluesky actor, merged with the profile.
  const hostedProfile = async (username: string) => {
    const actorId = await createProfile(username)
    const did = didOf(username)
    await database.initializePdsRepo({
      did,
      actorId,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: `did:key:zQ3sh${username}`,
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle: `${username}.pds.${TEST_DOMAIN}`,
      blocks: [],
      events: []
    })
    await database.saveBlueskyAccount({
      actorId,
      did,
      handle: `${username}.pds.${TEST_DOMAIN}`,
      pdsUrl: `https://${TEST_DOMAIN}`,
      authType: 'hosted',
      domainHandle: false
    })
    return { actorId, did }
  }

  const linkedProfile = async (username: string) => {
    const actorId = await createProfile(username)
    const did = didOf(username)
    await database.saveBlueskyAccount({
      actorId,
      did,
      handle: `${username}.bsky.social`,
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    return { actorId, did }
  }

  // P, cross-posted to `did` as `rkey`, and (unless `stored` is false) Q.
  const crosspost = async (
    actorId: string,
    did: string | null,
    rkey: string,
    {
      posted = true,
      stored = true,
      uriDid = did
    }: { posted?: boolean; stored?: boolean; uriDid?: string | null } = {}
  ) => {
    const apStatusId = `${actorId}/statuses/${rkey}`
    await database.createNote({
      id: apStatusId,
      url: apStatusId,
      actorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A post'
    })
    const uri = `at://${uriDid}/app.bsky.feed.post/${rkey}`
    await database.claimBlueskyCrosspost({ statusId: apStatusId, actorId, did })
    if (posted) {
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: apStatusId
      })
      await database.markBlueskyCrosspostPosted({
        statusId: apStatusId,
        attemptId: attemptId!,
        uri,
        cid: `cid-${rkey}`
      })
    }
    let blueskyStatusId: string | null = null
    if (stored && uriDid) {
      const owner = (await database.upsertBlueskyActor({
        did: uriDid,
        handle: `${rkey}.bsky.social`
      })) as string
      blueskyStatusId = (await database.upsertBlueskyPost({
        uri,
        cid: `cid-${rkey}`,
        did: uriDid,
        rkey,
        actorId: owner,
        text: '<p>A post</p>',
        createdAt: Date.now(),
        attachments: []
      }))!.statusId
    }
    return { apStatusId, blueskyStatusId, uri }
  }

  describe('getBlueskyPostPairs', () => {
    it('groups a hosted copy, found from either half', async () => {
      const { actorId, did } = await hostedProfile('pairhosted')
      const pair = await crosspost(actorId, did, '3kpairhosted')

      expect(
        await database.getBlueskyPostPairs({ statusIds: [pair.apStatusId] })
      ).toEqual([pair])
      expect(
        await database.getBlueskyPostPairs({
          statusIds: [pair.blueskyStatusId!, 'https://unrelated.test/s/1']
        })
      ).toEqual([pair])
    })

    it('groups an outside link copy, and one not stored yet with no copy id', async () => {
      const { actorId, did } = await linkedProfile('pairlinked')
      const stored = await crosspost(actorId, did, '3kpairlinked')
      const missing = await crosspost(actorId, did, '3kpairmissing', {
        stored: false
      })

      const pairs = await database.getBlueskyPostPairs({
        statusIds: [stored.apStatusId, missing.apStatusId]
      })
      expect(pairs).toHaveLength(2)
      expect(pairs).toEqual(
        expect.arrayContaining([stored, { ...missing, blueskyStatusId: null }])
      )
    })

    it('does not group a copy that is not posted or has no DID', async () => {
      const { actorId, did } = await linkedProfile('pairunposted')
      const pending = await crosspost(actorId, did, '3kpairpending', {
        posted: false,
        stored: false
      })
      const legacy = await crosspost(actorId, null, '3kpairlegacy', {
        uriDid: did
      })
      // A row that is no longer posted, whatever its uri says.
      const failed = await crosspost(actorId, did, '3kpairfailed')
      await db
        .updateTable('bluesky_crossposts')
        .set({ state: 'failed' })
        .where('statusId', '=', failed.apStatusId)
        .execute()

      expect(
        await database.getBlueskyPostPairs({
          statusIds: [pending.apStatusId, legacy.apStatusId, failed.apStatusId]
        })
      ).toEqual([])
    })

    it('stops grouping after an unlink or a relink to another DID', async () => {
      const unlinked = await linkedProfile('pairunlinked')
      const unlinkedPair = await crosspost(
        unlinked.actorId,
        unlinked.did,
        '3kpairunlinked'
      )
      await database.deleteBlueskyAccount({ actorId: unlinked.actorId })

      const relinked = await linkedProfile('pairrelinked')
      const relinkedPair = await crosspost(
        relinked.actorId,
        relinked.did,
        '3kpairrelinked'
      )
      await database.deleteBlueskyAccount({ actorId: relinked.actorId })
      await database.saveBlueskyAccount({
        actorId: relinked.actorId,
        did: didOf('pairrelinkednew'),
        handle: 'pairrelinkednew.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })

      expect(
        await database.getBlueskyPostPairs({
          statusIds: [
            unlinkedPair.apStatusId,
            unlinkedPair.blueskyStatusId!,
            relinkedPair.apStatusId,
            relinkedPair.blueskyStatusId!
          ]
        })
      ).toEqual([])
    })

    it('stops grouping a hosted copy once the merge row is gone (a split)', async () => {
      const { actorId, did } = await hostedProfile('pairsplit')
      const pair = await crosspost(actorId, did, '3kpairsplit')
      await db
        .deleteFrom('bluesky_profile_merges')
        .where('apActorId', '=', actorId)
        .execute()

      expect(
        await database.getBlueskyPostPairs({
          statusIds: [pair.apStatusId, pair.blueskyStatusId!]
        })
      ).toEqual([])
    })
  })

  describe('tombstones', () => {
    it('removes the copy and tombstones it, refuses it afterwards, and repeats as a no-op', async () => {
      const { actorId, did } = await linkedProfile('tombstoned')
      const pair = await crosspost(actorId, did, '3ktombstoned')

      expect(await database.deleteBlueskyNativeCopy({ uri: pair.uri })).toBe(
        true
      )
      expect(
        await database.getStatus({ statusId: pair.blueskyStatusId! })
      ).toBeNull()
      expect(await database.getBlueskyRecordByUri({ uri: pair.uri })).toBe(null)
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      expect(await database.deleteBlueskyNativeCopy({ uri: pair.uri })).toBe(
        false
      )
      expect(
        await database.upsertBlueskyPost({
          uri: pair.uri,
          cid: 'cid-again',
          did,
          rkey: '3ktombstoned',
          actorId: blueskyActorId(did),
          text: '<p>Stale</p>',
          createdAt: Date.now(),
          attachments: []
        })
      ).toBeNull()
      // The fediverse post is not touched.
      expect(
        await database.getStatus({ statusId: pair.apStatusId })
      ).not.toBeNull()
    })

    it('tombstones a URI that was never stored', async () => {
      const uri = `at://${didOf('neverstored')}/app.bsky.feed.post/3knever`
      expect(await database.deleteBlueskyNativeCopy({ uri })).toBe(false)
      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(true)
    })

    it('clears the tombstone when the same record is posted again', async () => {
      const { actorId, did } = await linkedProfile('reposted')
      const pair = await crosspost(actorId, did, '3kreposted')
      await database.deleteBlueskyNativeCopy({ uri: pair.uri })
      await database.deleteBlueskyCrosspost({ statusId: pair.apStatusId })

      await database.claimBlueskyCrosspost({
        statusId: pair.apStatusId,
        actorId,
        did
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: pair.apStatusId
      })
      // A stale attempt clears nothing.
      expect(
        await database.markBlueskyCrosspostPosted({
          statusId: pair.apStatusId,
          attemptId: 'not-the-attempt',
          uri: pair.uri,
          cid: 'cid-new'
        })
      ).toBe(false)
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      expect(
        await database.markBlueskyCrosspostPosted({
          statusId: pair.apStatusId,
          attemptId: attemptId!,
          uri: pair.uri,
          cid: 'cid-new'
        })
      ).toBe(true)
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        false
      )
      expect(
        await database.upsertBlueskyPost({
          uri: pair.uri,
          cid: 'cid-new',
          did,
          rkey: '3kreposted',
          actorId: blueskyActorId(did),
          text: '<p>Back</p>',
          createdAt: Date.now(),
          attachments: []
        })
      ).toEqual({ statusId: blueskyPostId(did, '3kreposted'), created: true })
    })

    it('lists only the URIs neither stored nor tombstoned, in order', async () => {
      const { actorId, did } = await linkedProfile('unstored')
      const stored = await crosspost(actorId, did, '3kunstoreda')
      const tombstoned = await crosspost(actorId, did, '3kunstoredb')
      await database.deleteBlueskyNativeCopy({ uri: tombstoned.uri })
      // A record whose status is gone counts as not stored.
      const orphan = await crosspost(actorId, did, '3kunstoredc')
      await database.deleteStatus({ statusId: orphan.blueskyStatusId! })
      const fresh = `at://${did}/app.bsky.feed.post/3kunstoredd`

      expect(
        await database.getUnstoredBlueskyPostUris({
          uris: [fresh, stored.uri, tombstoned.uri, orphan.uri, fresh]
        })
      ).toEqual([fresh, orphan.uri])
    })

    it('lists an actor posted cross-post URIs, newest first', async () => {
      const { actorId, did } = await linkedProfile('postedlist')
      const older = await crosspost(actorId, did, '3kpostedolder', {
        stored: false
      })
      await crosspost(actorId, did, '3kpostedpending', {
        posted: false,
        stored: false
      })
      await db
        .updateTable('bluesky_crossposts')
        .set({ createdAt: new Date(Date.now() - 60_000) })
        .where('statusId', '=', older.apStatusId)
        .execute()
      const newer = await crosspost(actorId, did, '3kpostednewer', {
        stored: false
      })
      // The newest one went to a DID the account no longer holds.
      await crosspost(actorId, didOf('postedlistold'), '3kpostedforeign', {
        stored: false
      })

      expect(
        await database.getPostedBlueskyCrosspostUris({ actorId, did })
      ).toEqual([newer.uri, older.uri])
      expect(
        await database.getPostedBlueskyCrosspostUris({ actorId, did, limit: 1 })
      ).toEqual([newer.uri])
      // Never an unbounded read for a limit below 1 (SQLite reads LIMIT -1
      // as no limit).
      for (const limit of [0, -1]) {
        expect(
          await database.getPostedBlueskyCrosspostUris({ actorId, did, limit })
        ).toEqual([])
      }
    })
  })

  describe('removal', () => {
    // A plugin that throws on the first statement `matches`, or blanks the
    // rows of the first one `blanks`, to stand in for a failure or a race.
    const tamper = ({
      throws,
      blanks
    }: {
      throws?: (node: RootOperationNode) => boolean
      blanks?: (node: RootOperationNode) => boolean
    }): KyselyPlugin => {
      const blanked = new Set<unknown>()
      let done = false
      return {
        transformQuery: ({ node, queryId }) => {
          if (!done && throws?.(node)) {
            done = true
            throw new Error('statement failed')
          }
          if (!done && blanks?.(node)) {
            done = true
            blanked.add(queryId)
          }
          return node
        },
        transformResult: async ({ result, queryId }) =>
          blanked.has(queryId) ? { ...result, rows: [] } : result
      }
    }
    const touches = (node: RootOperationNode, kind: string, table: string) =>
      node.kind === kind && JSON.stringify(node).includes(`"${table}"`)

    it('keeps the tombstone when the status delete fails', async () => {
      const { actorId, did } = await linkedProfile('removalfails')
      const pair = await crosspost(actorId, did, '3kremovalfails')
      const failing = db.withPlugin(
        tamper({
          throws: (node) => touches(node, 'DeleteQueryNode', 'bluesky_records')
        })
      )

      await expect(
        deleteBlueskyNativeCopy(failing, { uri: pair.uri })
      ).rejects.toThrow('statement failed')

      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      expect(
        await database.getStatus({ statusId: pair.blueskyStatusId! })
      ).not.toBeNull()
      expect(await database.deleteBlueskyNativeCopy({ uri: pair.uri })).toBe(
        true
      )
    })

    it('leaves a stored post without an author alone', async () => {
      const did = didOf('noauthor')
      const statusId = blueskyPostId(did, '3knoauthor')
      const uri = `at://${did}/app.bsky.feed.post/3knoauthor`
      await db
        .insertInto('statuses')
        .values({
          id: statusId,
          url: statusId,
          type: 'Note',
          network: 'bluesky'
        })
        .execute()
      await db
        .insertInto('bluesky_records')
        .values({ statusId, uri, cid: 'cid-noauthor' })
        .execute()

      expect(await database.deleteBlueskyNativeCopy({ uri })).toBe(false)
      expect(
        await db
          .selectFrom('statuses')
          .select('id')
          .where('id', '=', statusId)
          .executeTakeFirst()
      ).toEqual({ id: statusId })
      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(true)
    })

    it('refuses a copy tombstoned while it was being stored', async () => {
      const did = didOf('storerace')
      const uri = `at://${did}/app.bsky.feed.post/3kstorerace`
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: 'storerace.bsky.social'
      })) as string
      await database.deleteBlueskyNativeCopy({ uri })
      // The fast-path check misses the tombstone, as if it landed just after.
      const racing = db.withPlugin(
        tamper({
          blanks: (node) =>
            touches(node, 'SelectQueryNode', 'bluesky_record_tombstones')
        })
      )

      expect(
        await upsertBlueskyPost(racing, {
          uri,
          cid: 'cid-storerace',
          did,
          rkey: '3kstorerace',
          actorId: owner,
          text: '<p>late</p>',
          createdAt: Date.now(),
          attachments: []
        })
      ).toBeNull()
      expect(await database.getBlueskyRecordByUri({ uri })).toBeNull()
    })

    it('removes the copies of a purged profile: its hosted posts and its cross-posts to a DID it holds', async () => {
      const hosted = await hostedProfile('purgehosted')
      const hostedPair = await crosspost(
        hosted.actorId,
        hosted.did,
        '3kpurgehosted'
      )
      const linked = await linkedProfile('purgelinked')
      const linkedPair = await crosspost(
        linked.actorId,
        linked.did,
        '3kpurgelinked'
      )
      // A copy on a DID the profile no longer holds is someone else's now.
      const stale = await crosspost(
        linked.actorId,
        didOf('purgelinkedold'),
        '3kpurgestale'
      )

      await database.deleteActorData({ actorId: hosted.actorId })
      await database.deleteActorData({ actorId: linked.actorId })

      for (const pair of [hostedPair, linkedPair]) {
        expect(
          await database.getStatus({ statusId: pair.blueskyStatusId! })
        ).toBeNull()
        expect(
          await database.isBlueskyRecordTombstoned({ uri: pair.uri })
        ).toBe(true)
      }
      expect(
        await database.getStatus({ statusId: stale.blueskyStatusId! })
      ).not.toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: stale.uri })).toBe(
        false
      )
    })

    it('removes the posts of a purged Bluesky owner, counted once', async () => {
      const { actorId, did } = await hostedProfile('purgeowner')
      const pair = await crosspost(actorId, did, '3kpurgeowner')
      const owner = blueskyActorId(did)
      const before = await getCounterValue(
        db,
        CounterKey.serviceTotalStatuses()
      )

      await database.deleteActorData({ actorId: owner })

      expect(
        await database.getStatus({ statusId: pair.blueskyStatusId! })
      ).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      expect(await getCounterValue(db, CounterKey.serviceTotalStatuses())).toBe(
        before - 1
      )
    })
  })

  describe('removing only the copy, in bulk and under a lock', () => {
    // A stored self-thread of `count` posts by the DID's Bluesky actor, each
    // a reply to the one before.
    const storeThread = async (did: string, prefix: string, count: number) => {
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: `${prefix}.bsky.social`
      })) as string
      const posts: { uri: string; statusId: string }[] = []
      for (let index = 0; index < count; index++) {
        const rkey = `${prefix}${String(index).padStart(3, '0')}`
        const uri = `at://${did}/app.bsky.feed.post/${rkey}`
        const stored = (await database.upsertBlueskyPost({
          uri,
          cid: `cid-${rkey}`,
          did,
          rkey,
          actorId: owner,
          text: '<p>thread</p>',
          createdAt: Date.now() + index,
          replyToStatusId: posts.at(-1)?.statusId,
          attachments: []
        }))!
        posts.push({ uri, statusId: stored.statusId })
      }
      return posts
    }

    it('removes only the copy itself, never the author replies below it', async () => {
      const did = didOf('selfthread')
      const [first, second, third] = await storeThread(did, 'selft', 3)

      expect(await database.deleteBlueskyNativeCopy({ uri: first.uri })).toBe(
        true
      )

      expect(await database.getStatus({ statusId: first.statusId })).toBeNull()
      for (const post of [second, third]) {
        expect(
          await database.getStatus({ statusId: post.statusId })
        ).not.toBeNull()
        expect(
          await database.isBlueskyRecordTombstoned({ uri: post.uri })
        ).toBe(false)
      }
    })

    it('purges a long stored self-thread of a hosted DID in bulk', async () => {
      const { actorId, did } = await hostedProfile('longthread')
      const posts = await storeThread(did, 'longt', 120)

      await database.deleteActorData({ actorId })

      const left = await db
        .selectFrom('statuses')
        .select('id')
        .where('actorId', '=', blueskyActorId(did))
        .execute()
      expect(left).toEqual([])
      const tombstones = await db
        .selectFrom('bluesky_record_tombstones')
        .select('uri')
        .where(
          'uri',
          'in',
          posts.map((post) => post.uri)
        )
        .execute()
      expect(tombstones).toHaveLength(120)
    })

    it('leaves the posts of a repo that moved out when its profile is purged', async () => {
      const { actorId, did } = await hostedProfile('movedpurge')
      // The move-out finished: the directory points at another PDS and the
      // copy left here gave up its handle.
      await db
        .updateTable('pds_repos')
        .set({
          handle: null,
          plcOperation: JSON.stringify({
            type: 'plc_operation',
            services: {
              atproto_pds: {
                type: 'AtprotoPersonalDataServer',
                endpoint: 'https://dest.pds.example'
              }
            }
          })
        })
        .where('did', '=', did)
        .execute()
      // Stored by another profile that linked the moved account.
      const [live] = await storeThread(did, 'movedp', 1)

      await database.deleteActorData({ actorId })

      expect(
        await database.getStatus({ statusId: live.statusId })
      ).not.toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: live.uri })).toBe(
        false
      )
    })

    it('makes a store of a URI wait for a removal holding its lock', async () => {
      const did = didOf('lockrace')
      const uri = `at://${did}/app.bsky.feed.post/3klockrace`
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: 'lockrace.bsky.social'
      })) as string
      let locked!: () => void
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve
      })
      let release!: () => void
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      // A removal: locks the URI, then tombstones it before it commits.
      const removal = db.transaction().execute(async (trx) => {
        await lockBlueskyRecord(trx, uri)
        locked()
        await released
        await trx
          .insertInto('bluesky_record_tombstones')
          .values({ uri })
          .execute()
      })
      await isLocked
      let settled = false
      const store = upsertBlueskyPost(db, {
        uri,
        cid: 'cid-lockrace',
        did,
        rkey: '3klockrace',
        actorId: owner,
        text: '<p>racing</p>',
        createdAt: Date.now(),
        attachments: []
      }).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      // Still waiting for the lock (or, on SQLite, for the one connection).
      expect(settled).toBe(false)
      release()
      await removal

      expect(await store).toBeNull()
      expect(await database.getBlueskyRecordByUri({ uri })).toBeNull()
    })

    it('makes a removal of a URI wait for a store holding its lock', async () => {
      const did = didOf('lockstore')
      const uri = `at://${did}/app.bsky.feed.post/3klockstore`
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: 'lockstore.bsky.social'
      })) as string
      let stored!: () => void
      const isStored = new Promise<void>((resolve) => {
        stored = resolve
      })
      let release!: () => void
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      // A store that has inserted the copy but not committed yet.
      const store = db.transaction().execute(async (trx) => {
        await upsertBlueskyPost(trx, {
          uri,
          cid: 'cid-lockstore',
          did,
          rkey: '3klockstore',
          actorId: owner,
          text: '<p>storing</p>',
          createdAt: Date.now(),
          attachments: []
        })
        stored()
        await released
      })
      await isStored
      let settled = false
      const removal = deleteBlueskyNativeCopy(db, { uri }).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(settled).toBe(false)
      release()
      await store

      expect(await removal).toBe(true)
      expect(await database.getBlueskyRecordByUri({ uri })).toBeNull()
    })

    it('makes an align of a URI wait for another holding its lock, then read the repo after it', async () => {
      const { did } = await hostedProfile('lockalign')
      const uri = `at://${did}/app.bsky.feed.post/3klockalign`
      let locked!: () => void
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve
      })
      let release!: () => void
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      // A delete's align: locked, it read no record, and tombstones it.
      const deleting = db.transaction().execute(async (trx) => {
        await lockBlueskyRecord(trx, uri)
        locked()
        await released
        await trx
          .insertInto('bluesky_record_tombstones')
          .values({ uri })
          .execute()
      })
      await isLocked
      // The post written again, then that write's align.
      const written = db
        .insertInto('pds_records')
        .values({
          did,
          collection: 'app.bsky.feed.post',
          rkey: '3klockalign',
          cid: 'cid-lockalign',
          repoRev: '1'
        })
        .execute()
      let settled = false
      const align = written
        .then(() => alignBlueskyCopyWithRepo(db, { uri }))
        .finally(() => {
          settled = true
        })
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(settled).toBe(false)
      release()
      await deleting

      expect(await align).toBe('cid-lockalign')
      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(false)
    })

    it('purges many cross-post copies in one bulk pass, with no per-URI lock', async () => {
      const { actorId, did } = await linkedProfile('manycopies')
      const pairs = []
      for (let index = 0; index < 120; index++) {
        pairs.push(
          await crosspost(
            actorId,
            did,
            `3kmany${String(index).padStart(3, '0')}`
          )
        )
      }
      let recordDeletes = 0
      let advisoryLocks = 0
      const counting: KyselyPlugin = {
        transformQuery: ({ node }) => {
          if (
            node.kind === 'DeleteQueryNode' &&
            JSON.stringify(node).includes('"bluesky_records"')
          ) {
            recordDeletes += 1
          }
          if (JSON.stringify(node).includes('pg_advisory_xact_lock')) {
            advisoryLocks += 1
          }
          return node
        },
        transformResult: async ({ result }) => result
      }

      await deleteActorData(db.withPlugin(counting), { actorId })

      expect(recordDeletes).toBe(1)
      expect(advisoryLocks).toBe(0)
      const left = await db
        .selectFrom('statuses')
        .select('id')
        .where(
          'id',
          'in',
          pairs.map((pair) => pair.blueskyStatusId!)
        )
        .execute()
      expect(left).toEqual([])
      const tombstones = await db
        .selectFrom('bluesky_record_tombstones')
        .select('uri')
        .where(
          'uri',
          'in',
          pairs.map((pair) => pair.uri)
        )
        .execute()
      expect(tombstones).toHaveLength(120)
    })

    it('cleans up the posts of a hosted repo whose delete stopped after its status flipped', async () => {
      const { actorId, did } = await hostedProfile('halfdeleted')
      const [left] = await storeThread(did, 'halfd', 1)
      // What deleteHostedBlueskyAccount does before its copy removal: the
      // status flip, which re-keys the repo to `deleted:<did>`. It stopped
      // there, so the hosted account row is left.
      expect(
        await database.updatePdsRepoStatus({ did, status: 'deleted' })
      ).toBe(true)
      expect(
        (
          await db
            .selectFrom('pds_repos')
            .select('actorId')
            .where('did', '=', did)
            .executeTakeFirst()
        )?.actorId
      ).toBe(`deleted:${did}`)

      await database.deleteActorData({ actorId })

      expect(await database.getStatus({ statusId: left.statusId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: left.uri })).toBe(
        true
      )
    })

    it("removes another actor's boost of a removed copy, and the booster's count", async () => {
      const did = didOf('boostedcopy')
      const [copy] = await storeThread(did, 'boostc', 1)
      const boosterId = await createProfile('copybooster')
      const boostId = `${boosterId}/statuses/boost-of-copy`
      await database.createAnnounce({
        id: boostId,
        actorId: boosterId,
        originalStatusId: copy.statusId,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      })
      const before = await getCounterValue(
        db,
        CounterKey.totalStatus(boosterId)
      )

      await database.deleteBlueskyNativeCopy({ uri: copy.uri })

      expect(await database.getStatus({ statusId: boostId })).toBeNull()
      expect(await getCounterValue(db, CounterKey.totalStatus(boosterId))).toBe(
        before - 1
      )
    })

    it('removes a full chunk of URIs within the SQLite binding limit', async () => {
      const did = didOf('fullchunk')
      // 999 URIs: SQLite's whole binding budget, before the `'bluesky'` the
      // same statement binds.
      const uris = Array.from(
        { length: 999 },
        (_, index) => `at://${did}/app.bsky.feed.post/3kfull${index}`
      )

      // The most values any one statement binds (SQLite's driver here allows
      // more than 999, so the bound is checked rather than hit).
      let mostBound = 0
      const counting: KyselyPlugin = {
        transformQuery: ({ node, queryId }) => {
          const { parameters } = db.getExecutor().compileQuery(node, queryId)
          mostBound = Math.max(mostBound, parameters.length)
          return node
        },
        transformResult: async ({ result }) => result
      }

      await deleteBlueskyNativeCopiesByUris(db.withPlugin(counting), { uris })

      // PostgreSQL has no such bound (its chunks are 1000 values).
      if (getDialectName(db) === 'sqlite') {
        expect(mostBound).toBeLessThanOrEqual(SQLITE_MAX_BINDINGS)
      }
      const tombstones = await db
        .selectFrom('bluesky_record_tombstones')
        .select((eb) => eb.fn.countAll().as('count'))
        .where('uri', 'like', `at://${did}/%`)
        .executeTakeFirstOrThrow()
      expect(Number(tombstones.count)).toBe(999)
    })
  })
  describe('refreshing a stored copy (upsertBlueskyPost with refresh)', () => {
    // A copy stored at cid C1 of a post in a hosted repo whose record is now
    // at `repoCid`.
    const storedAt = async (username: string, repoCid: string) => {
      const { did } = await hostedProfile(username)
      const rkey = `3k${username}`
      const uri = `at://${did}/app.bsky.feed.post/${rkey}`
      await db
        .insertInto('pds_records')
        .values({
          did,
          collection: 'app.bsky.feed.post',
          rkey,
          cid: repoCid,
          repoRev: '1'
        })
        .execute()
      const actorId = (await database.upsertBlueskyActor({
        did,
        handle: `${username}.bsky.social`
      })) as string
      const post = {
        uri,
        did,
        rkey,
        actorId,
        createdAt: Date.now() - 1000
      }
      const { statusId } = (await upsertBlueskyPost(db, {
        ...post,
        cid: 'cid-c1',
        text: '<p>first words</p>',
        attachments: [
          { url: 'https://cdn.example/old.jpg', mediaType: 'image/jpeg' }
        ]
      }))!
      return { post, statusId, uri }
    }

    const refreshed = {
      text: '<p>second words</p>',
      attachments: [
        {
          url: 'https://cdn.example/new.jpg',
          mediaType: 'image/jpeg',
          description: 'new'
        }
      ],
      sensitive: true,
      refresh: true
    }

    it('writes one revision when two refreshes of the same version race', async () => {
      const { post, statusId } = await storedAt('refreshrace', 'cid-c2')

      await Promise.all([
        upsertBlueskyPost(db, { ...post, ...refreshed, cid: 'cid-c2' }),
        upsertBlueskyPost(db, { ...post, ...refreshed, cid: 'cid-c2' })
      ])

      const history = await db
        .selectFrom('status_history')
        .select('id')
        .where('statusId', '=', statusId)
        .execute()
      expect(history).toHaveLength(1)
    })

    it('rewrites the text, media, content warning, cid and search document from the repo version', async () => {
      const { post, statusId, uri } = await storedAt('refreshok', 'cid-c2')

      await upsertBlueskyPost(db, { ...post, ...refreshed, cid: 'cid-c2' })

      const status = await database.getStatus({ statusId })
      expect(status && 'text' in status ? status.text : null).toBe(
        '<p>second words</p>'
      )
      expect(status && 'sensitive' in status ? status.sensitive : null).toBe(
        true
      )
      expect(
        status && 'attachments' in status
          ? status.attachments.map((attachment) => attachment.url)
          : null
      ).toEqual(['https://cdn.example/new.jpg'])
      expect((await database.getBlueskyRecordByUri({ uri }))?.cid).toBe(
        'cid-c2'
      )
      const document = await db
        .selectFrom('search_documents')
        .select('documentText')
        .where('entityType', '=', 'status')
        .where('entityId', '=', statusId)
        .executeTakeFirst()
      expect(document?.documentText).toContain('second words')
      expect(document?.documentText).not.toContain('first words')

      // The rewrite is an edit: the previous version is in the history.
      const edited = (await database.getStatus({ statusId })) as Status
      expect(edited.edits).toHaveLength(1)
      const [previous] = (
        await db
          .selectFrom('status_history')
          .select('data')
          .where('statusId', '=', statusId)
          .execute()
      ).map((row) => row.data as Record<string, unknown>)
      expect(previous).toMatchObject({
        text: '<p>first words</p>',
        pollOptions: null,
        attachments: [
          expect.objectContaining({ url: 'https://cdn.example/old.jpg' })
        ]
      })
    })

    it("keeps a hosted post's rule: a newer edit without refresh does not rewrite it", async () => {
      const { post, statusId, uri } = await storedAt('hostededit', 'cid-c2')

      await upsertBlueskyPost(db, {
        ...post,
        ...refreshed,
        refresh: false,
        cid: 'cid-c2',
        editedAt: Date.now()
      })

      const status = (await database.getStatus({ statusId })) as Status
      expect(status && 'text' in status ? status.text : null).toBe(
        '<p>first words</p>'
      )
      expect(status.edits).toHaveLength(0)
      expect((await database.getBlueskyRecordByUri({ uri }))?.cid).toBe(
        'cid-c1'
      )
    })

    it('leaves a tombstoned post untouched', async () => {
      const { post, statusId, uri } = await storedAt('tombstonededit', 'cid-c2')
      await database.deleteBlueskyNativeCopy({ uri })

      expect(
        await upsertBlueskyPost(db, {
          ...post,
          ...refreshed,
          cid: 'cid-c2',
          editedAt: Date.now()
        })
      ).toBeNull()
      expect(await database.getStatus({ statusId })).toBeNull()
    })

    it('leaves the copy when the view is not the record the repo holds now', async () => {
      const { post, statusId, uri } = await storedAt('refreshold', 'cid-c3')

      await upsertBlueskyPost(db, { ...post, ...refreshed, cid: 'cid-c2' })

      const status = await database.getStatus({ statusId })
      expect(status && 'text' in status ? status.text : null).toBe(
        '<p>first words</p>'
      )
      expect((await database.getBlueskyRecordByUri({ uri }))?.cid).toBe(
        'cid-c1'
      )
    })
  })
})
