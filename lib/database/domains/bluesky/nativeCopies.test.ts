import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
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

      expect(await database.getPostedBlueskyCrosspostUris({ actorId })).toEqual(
        [newer.uri, older.uri]
      )
      expect(
        await database.getPostedBlueskyCrosspostUris({ actorId, limit: 1 })
      ).toEqual([newer.uri])
    })
  })
})
