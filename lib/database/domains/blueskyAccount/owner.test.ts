import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { mergeHostedBlueskyOwnership } from '@/lib/stub/hostedBlueskyOwnership'

type Shape = 'old' | 'new'
const SHAPES: Shape[] = ['old', 'new']
const TARGET_DID = 'did:plc:ownertargetzzzzzzzzzzzz'
const TARGET_ID = blueskyActorId(TARGET_DID)
const POST_ID = `${TARGET_ID}/post/3kpost`

// The domain functions that take an acting profile and read or write the rows
// of its Bluesky owner, on the old shape (the profile owns them) and the new
// one (the Bluesky actor of the DID owns them, merged with the profile).
describe('Bluesky owner resolution', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.upsertBlueskyActor({
      did: TARGET_DID,
      handle: 'ownertarget.bsky.social'
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  // A local profile with a live hosted repo, its hosted account row, a follow
  // and a like, in the given shape.
  const seed = async (
    username: string,
    shape: Shape,
    { handle = `${username}.pds.${TEST_DOMAIN}` }: { handle?: string } = {}
  ) => {
    const accountId = await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actorId = `https://${TEST_DOMAIN}/users/${username}`
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'q')
      .slice(0, 24)}`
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
    await database.createBlueskyFollow({
      actorId,
      targetActorId: TARGET_ID,
      uri: `at://${did}/app.bsky.graph.follow/1`
    })
    await database.createBlueskyInteraction({
      actorId,
      statusId: POST_ID,
      kind: 'like',
      uri: `at://${did}/app.bsky.feed.like/1`
    })
    const owner =
      shape === 'new'
        ? await mergeHostedBlueskyOwnership(database, db, {
            apActorId: actorId,
            did
          })
        : actorId
    return { accountId, actorId, did, handle, owner }
  }

  const rowsOf = async (
    table: 'bluesky_accounts' | 'bluesky_follows' | 'bluesky_interactions',
    actorId: string
  ) =>
    (
      await db
        .selectFrom(table)
        .select('actorId')
        .where('actorId', '=', actorId)
        .execute()
    ).length

  describe.each(SHAPES)('on the %s shape', (shape) => {
    it('lets the hosted account send edits to its cross-posts', async () => {
      const { actorId, did } = await seed(`own-${shape}-edits`, shape)
      const statusId = `${actorId}/statuses/edited`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [],
        text: 'cross-posted'
      })
      await database.claimBlueskyCrosspost({ statusId, actorId, did })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId
      })
      await database.markBlueskyCrosspostPosted({
        statusId,
        attemptId: attemptId ?? '',
        uri: `at://${did}/app.bsky.feed.post/3kedited`,
        cid: `bafyrei${'c'.repeat(52)}`
      })

      expect(await database.canSendBlueskyPostEdits({ actorId, did })).toBe(
        true
      )
      expect(
        (
          await database.getBlueskyCrosspostsByStatusIds({
            statusIds: [statusId]
          })
        ).get(statusId)?.editGranted
      ).toBe(true)
      // A page past SQLite's binding limit still reads, the owner lookup's
      // own bindings reserved.
      const page = [
        ...Array.from(
          { length: 2500 },
          (_, index) => `${actorId}/none/${index}`
        ),
        statusId
      ]
      expect(
        (
          await database.getBlueskyCrosspostsByStatusIds({ statusIds: page })
        ).get(statusId)?.editGranted
      ).toBe(true)
    })

    it('resolves the owner and the hosting profile both ways', async () => {
      const { actorId, owner } = await seed(`own-${shape}-resolve`, shape)
      expect(await database.getBlueskyOwnerActorId({ actorId })).toBe(owner)
      expect(await database.getBlueskyOwnerActorId({ actorId: owner })).toBe(
        owner
      )
      expect(
        await database.getBlueskyHostingProfileId({ actorId: owner })
      ).toBe(actorId)
      expect(await database.getBlueskyHostingProfileId({ actorId })).toBe(
        actorId
      )
      const merge = await database.getBlueskyProfileMerge({
        apActorId: actorId
      })
      if (shape === 'old') {
        expect(merge).toBeNull()
      } else {
        expect(merge).toMatchObject({
          apActorId: actorId,
          blueskyActorId: owner
        })
        expect(
          await database.getBlueskyProfileMerge({ blueskyActorId: owner })
        ).toEqual(merge)
      }
    })

    it('reads and updates the account row, repo, follows and likes through the profile', async () => {
      const { actorId, did, owner } = await seed(`own-${shape}-rows`, shape)

      expect(await database.getBlueskyAccount({ actorId })).toMatchObject({
        actorId: owner,
        did
      })
      expect(await database.getPdsRepo({ actorId })).toMatchObject({ did })

      await database.updateBlueskyNotificationsSeenAt({ actorId, seenAt: 5000 })
      await database.updateBlueskyCrosspostDefault({
        actorId,
        crosspostByDefault: true
      })
      await database.updateBlueskyAccountIdentity({
        actorId,
        handle: 'renamed.example',
        pdsUrl: `https://pds.${TEST_DOMAIN}`,
        domainHandle: false
      })
      await database.updateBlueskyAccountSync({
        actorId,
        lastSyncedAt: 7000,
        syncError: 'boom'
      })
      expect(await database.getBlueskyAccount({ actorId })).toMatchObject({
        notificationsSeenAt: 5000,
        crosspostByDefault: true,
        handle: 'renamed.example',
        lastSyncedAt: 7000,
        syncError: 'boom'
      })

      expect(
        await database.getBlueskyFollow({ actorId, targetActorId: TARGET_ID })
      ).toMatchObject({ uri: `at://${did}/app.bsky.graph.follow/1` })
      expect(await database.getBlueskyFollowTargetIds({ actorId })).toEqual([
        TARGET_ID
      ])
      expect(
        await database.getBlueskyInteraction({
          actorId,
          statusId: POST_ID,
          kind: 'like'
        })
      ).toMatchObject({ uri: `at://${did}/app.bsky.feed.like/1` })

      // New rows land on the owner.
      await database.createBlueskyInteraction({
        actorId,
        statusId: POST_ID,
        kind: 'repost',
        uri: `at://${did}/app.bsky.feed.repost/1`
      })
      expect(await rowsOf('bluesky_interactions', owner)).toBe(2)
      await database.deleteBlueskyInteraction({
        actorId,
        statusId: POST_ID,
        kind: 'repost'
      })
      await database.deleteBlueskyFollow({ actorId, targetActorId: TARGET_ID })
      await database.createBlueskyFollow({
        actorId,
        targetActorId: TARGET_ID,
        uri: `at://${did}/app.bsky.graph.follow/2`
      })
      expect(await rowsOf('bluesky_follows', owner)).toBe(1)
      expect(await rowsOf('bluesky_interactions', owner)).toBe(1)
      if (shape === 'new') {
        expect(await rowsOf('bluesky_follows', actorId)).toBe(0)
        expect(await rowsOf('bluesky_interactions', actorId)).toBe(0)
      }
    })

    it('relinks the same hosted DID in place, keeping the row on its owner', async () => {
      const { actorId, did, handle, owner } = await seed(
        `own-${shape}-relink`,
        shape
      )
      expect(
        await database.saveBlueskyAccount({
          actorId,
          did,
          handle,
          pdsUrl: `https://pds.${TEST_DOMAIN}`,
          authType: 'hosted',
          domainHandle: false
        })
      ).toBe('saved')
      expect(await rowsOf('bluesky_accounts', owner)).toBe(1)
      expect(await rowsOf('bluesky_follows', owner)).toBe(1)
      if (shape === 'new') {
        expect(await rowsOf('bluesky_accounts', actorId)).toBe(0)
      }
    })

    it('deletes the hosted account row, follows and likes through the profile', async () => {
      const { actorId, did, owner } = await seed(`own-${shape}-delete`, shape)
      expect(
        await database.deleteBlueskyAccount({ actorId, hostedDid: did })
      ).toBe(true)
      expect(await rowsOf('bluesky_accounts', owner)).toBe(0)
      expect(await rowsOf('bluesky_follows', owner)).toBe(0)
      expect(await rowsOf('bluesky_interactions', owner)).toBe(0)
    })

    it('lists the profile, never its Bluesky owner, to sync', async () => {
      const { actorId, owner } = await seed(`own-${shape}-sync`, shape)
      const list = await database.listBlueskyAccountsToSync()
      expect(list).toContain(actorId)
      if (shape === 'new') expect(list).not.toContain(owner)
    })

    it('counts the profile’s Bluesky follows in a following-only account search', async () => {
      const { actorId } = await seed(`own-${shape}-search`, shape)
      expect(
        await database.searchAccountIds({
          q: 'ownertarget.bsky.social',
          limit: 5,
          followingActorId: actorId,
          exactActorIds: [TARGET_ID]
        })
      ).toEqual([TARGET_ID])
    })
  })

  describe('the sync list on the new shape', () => {
    it.each([
      ['suspended', { suspendedAt: new Date() }],
      ['being deleted', { deletionStatus: 'scheduled' }]
    ])(
      'leaves out an owner whose merged profile is %s',
      async (name, values) => {
        const { actorId } = await seed(
          `own-sync-${name.replace(/\s/g, '')}`,
          'new'
        )
        await db
          .updateTable('actors')
          .set(values)
          .where('id', '=', actorId)
          .execute()
        expect(await database.listBlueskyAccountsToSync()).not.toContain(
          actorId
        )
      }
    )

    it('leaves out an owner whose merged profile is on another account', async () => {
      const { actorId } = await seed('own-sync-split', 'new')
      await db
        .insertInto('accounts')
        .values({ id: 'acct-sync-split', email: 'split@test.llun.dev' })
        .execute()
      await db
        .updateTable('actors')
        .set({ accountId: 'acct-sync-split' })
        .where('id', '=', actorId)
        .execute()
      expect(await database.listBlueskyAccountsToSync()).not.toContain(actorId)
    })
  })

  // A bare served-domain handle: the repo's hosting profile, an admin on that
  // domain, decides it, whichever actor owns the repo.
  describe.each(SHAPES)(
    'a bare served-domain handle on the %s shape',
    (shape) => {
      const host = `${shape}-bare.${TEST_DOMAIN}`

      const seedAdmin = async (username: string, domain: string) => {
        const accountId = await database.createAccount({
          email: `${username}@${domain}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain,
          privateKey: `priv-${username}`,
          publicKey: `pub-${username}`
        })
        await db
          .updateTable('accounts')
          .set({ role: 'admin' })
          .where('id', '=', accountId)
          .execute()
        return `https://${domain}/users/${username}`
      }

      it('is held by the hosted repo while its hosting profile may hold it', async () => {
        const holderId = await seedAdmin(`own-${shape}-holder`, host)
        const did = `did:plc:${`own${shape}bareholder`.padEnd(24, 'q')}`
        await database.createPdsRepo({
          did,
          actorId: holderId,
          domain: host,
          handle: host,
          signingKey: 'v1:key',
          signingKeyDid: 'did:key:zQ3shbare',
          status: 'active'
        })
        const owner =
          shape === 'new'
            ? await mergeHostedBlueskyOwnership(database, db, {
                apActorId: holderId,
                did
              })
            : holderId
        expect(
          await database.isEligibleInstanceHandleHolder({
            actorId: owner,
            host
          })
        ).toBe(true)

        // Another admin on the domain may not claim it while the repo holds it.
        const otherId = await seedAdmin(`own-${shape}-claimer`, host)
        await database.saveBlueskyAccount({
          actorId: otherId,
          did: `did:plc:${`own${shape}claimer`.padEnd(24, 'q')}`,
          handle: 'claimer.example.com',
          pdsUrl: 'https://pds.example.net',
          authType: 'oauth',
          domainHandle: true
        })
        expect(
          await database.setBlueskyInstanceHandle({ actorId: otherId, host })
        ).toBe(false)
      })

      it('answers a claim on the owner’s account row through the hosting profile', async () => {
        const claimHost = `${shape}-claim.${TEST_DOMAIN}`
        const holderId = await seedAdmin(`own-${shape}-claim`, claimHost)
        const did = `did:plc:${`own${shape}claim`.padEnd(24, 'q')}`
        await database.createPdsRepo({
          did,
          actorId: holderId,
          domain: claimHost,
          handle: `claim.pds.${claimHost}`,
          signingKey: 'v1:key',
          signingKeyDid: 'did:key:zQ3shclaim',
          status: 'active'
        })
        await database.saveBlueskyAccount({
          actorId: holderId,
          did,
          handle: `claim.pds.${claimHost}`,
          pdsUrl: `https://pds.${claimHost}`,
          authType: 'hosted',
          domainHandle: false
        })
        const owner =
          shape === 'new'
            ? await mergeHostedBlueskyOwnership(database, db, {
                apActorId: holderId,
                did
              })
            : holderId
        expect(
          await database.canHoldInstanceHandle({
            actorId: holderId,
            host: claimHost
          })
        ).toBe(true)
        expect(
          await database.setBlueskyInstanceHandle({
            actorId: holderId,
            host: claimHost
          })
        ).toBe(true)
        expect(
          await database.getBlueskyAccountByInstanceHandle({ host: claimHost })
        ).toMatchObject({ actorId: owner, did })

        // A second admin's claim on the same host is refused: the holder's
        // claim still counts, through its hosting profile.
        const otherId = await seedAdmin(`own-${shape}-claim2`, claimHost)
        await database.saveBlueskyAccount({
          actorId: otherId,
          did: `did:plc:${`own${shape}claimtwo`.padEnd(24, 'q')}`,
          handle: 'claimtwo.example.com',
          pdsUrl: 'https://pds.example.net',
          authType: 'oauth',
          domainHandle: true
        })
        expect(
          await database.canHoldInstanceHandle({
            actorId: otherId,
            host: claimHost
          })
        ).toBe(false)
        expect(
          await database.setBlueskyInstanceHandle({
            actorId: otherId,
            host: claimHost
          })
        ).toBe(false)
      })
    }
  )

  // A merge row is followed only while it fits: the profile a keyed local
  // actor and the owner a keyless Bluesky actor on the same account.
  describe('a merge row that no longer fits is ignored', () => {
    const seedMergedAdmin = async (name: string) => {
      const host = `${name}.${TEST_DOMAIN}`
      const accountId = await database.createAccount({
        email: `${name}@${host}`,
        username: name,
        passwordHash: TEST_PASSWORD_HASH,
        domain: host,
        privateKey: `priv-${name}`,
        publicKey: `pub-${name}`
      })
      await db
        .updateTable('accounts')
        .set({ role: 'admin' })
        .where('id', '=', accountId)
        .execute()
      const actorId = `https://${host}/users/${name}`
      const did = `did:plc:${name
        .replace(/[^a-z]/g, '')
        .padEnd(24, 'f')
        .slice(0, 24)}`
      await database.createPdsRepo({
        did,
        actorId,
        domain: host,
        handle: `h.pds.${host}`,
        signingKey: 'v1:key',
        signingKeyDid: 'did:key:zQ3shfit',
        status: 'active'
      })
      await database.saveBlueskyAccount({
        actorId,
        did,
        handle: `h.pds.${host}`,
        pdsUrl: `https://pds.${host}`,
        authType: 'hosted',
        domainHandle: false
      })
      await database.createBlueskyFollow({
        actorId,
        targetActorId: TARGET_ID,
        uri: `at://${did}/app.bsky.graph.follow/1`
      })
      await database.createBlueskyInteraction({
        actorId,
        statusId: POST_ID,
        kind: 'like',
        uri: `at://${did}/app.bsky.feed.like/1`
      })
      const owner = await mergeHostedBlueskyOwnership(database, db, {
        apActorId: actorId,
        did
      })
      return { actorId, did, host, owner }
    }

    it.each([
      ['its owner is on another account', 'fitother', 'acct-fit-other'],
      ['its owner was disowned', 'fitdisowned', null]
    ])('when %s', async (_, name, ownerAccountId) => {
      const { actorId, host, owner } = await seedMergedAdmin(name)
      // While it fits, the profile reaches the owner's rows.
      expect(await database.getBlueskyAccount({ actorId })).not.toBeNull()
      expect(
        await database.isEligibleInstanceHandleHolder({ actorId: owner, host })
      ).toBe(true)

      if (ownerAccountId) {
        await db
          .insertInto('accounts')
          .values({ id: ownerAccountId, email: `${name}@other.test` })
          .execute()
      }
      await db
        .updateTable('actors')
        .set({ accountId: ownerAccountId })
        .where('id', '=', owner)
        .execute()

      expect(await database.getBlueskyOwnerActorId({ actorId })).toBe(actorId)
      expect(
        await database.getBlueskyHostingProfileId({ actorId: owner })
      ).toBe(owner)
      expect(await database.getBlueskyAccount({ actorId })).toBeNull()
      expect(await database.getPdsRepo({ actorId })).toBeNull()
      expect(await database.getBlueskyFollowTargetIds({ actorId })).toEqual([])
      expect(
        await database.getBlueskyInteraction({
          actorId,
          statusId: POST_ID,
          kind: 'like'
        })
      ).toBeNull()
      expect(
        await database.isEligibleInstanceHandleHolder({ actorId: owner, host })
      ).toBe(false)
    })

    // The bare handle follows the owner's suspension too, not only the
    // profile's.
    it('when the owner itself is suspended, the bare handle is held by nobody', async () => {
      const { actorId, host, owner } = await seedMergedAdmin('fitsuspended')
      expect(await database.setBlueskyInstanceHandle({ actorId, host })).toBe(
        true
      )
      expect(
        await database.getBlueskyAccountByInstanceHandle({ host })
      ).not.toBeNull()

      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', owner)
        .execute()

      for (const id of [actorId, owner]) {
        expect(
          await database.isEligibleInstanceHandleHolder({ actorId: id, host })
        ).toBe(false)
      }
      expect(await database.canHoldInstanceHandle({ actorId, host })).toBe(
        false
      )
      expect(await database.getBlueskyAccountByInstanceHandle({ host })).toBe(
        null
      )
      // Another admin on the domain may take it now.
      const otherAccount = await database.createAccount({
        email: `fitother2@${host}`,
        username: 'fitother2',
        passwordHash: TEST_PASSWORD_HASH,
        domain: host,
        privateKey: 'priv-fitother2',
        publicKey: 'pub-fitother2'
      })
      await db
        .updateTable('accounts')
        .set({ role: 'admin' })
        .where('id', '=', otherAccount)
        .execute()
      const otherId = `https://${host}/users/fitother2`
      await database.saveBlueskyAccount({
        actorId: otherId,
        did: 'did:plc:fitothertwoffffffffffff',
        handle: 'fitother2.example.com',
        pdsUrl: 'https://pds.example.net',
        authType: 'oauth',
        domainHandle: true
      })
      expect(
        await database.setBlueskyInstanceHandle({ actorId: otherId, host })
      ).toBe(true)
    })
  })
})
