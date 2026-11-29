import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { mergeHostedBlueskyOwnership } from '@/lib/stub/hostedBlueskyOwnership'

type Shape = 'old' | 'new'
const SHAPES: Shape[] = ['old', 'new']

// Moderation of a profile with a hosted Bluesky account, on the old shape (the
// profile owns the repo) and the new one (the Bluesky actor of the DID owns
// it, carries the account and is merged with the profile).
describe('moderation of a hosted Bluesky account', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  const seed = async (username: string, shape: Shape) => {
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
      .padEnd(24, 'm')
      .slice(0, 24)}`
    const handle = `${username}.pds.${TEST_DOMAIN}`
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
      targetActorId: blueskyActorId('did:plc:moderationtargetzzzzzzz'),
      uri: `at://${did}/app.bsky.graph.follow/1`
    })
    const owner =
      shape === 'new'
        ? await mergeHostedBlueskyOwnership(database, db, {
            apActorId: actorId,
            did
          })
        : actorId
    await db
      .insertInto('pds_sessions')
      .values({
        id: `session-${username}`,
        did,
        appPasswordId: `password-${username}`,
        currentRefreshJti: `jti-${username}`,
        expiresAt: new Date(Date.now() + 60_000)
      })
      .execute()
    return { accountId, actorId, did, owner }
  }

  const accountEvents = async (did: string) =>
    (
      await db
        .selectFrom('pds_events')
        .select('seq')
        .where('did', '=', did)
        .where('type', '=', 'account')
        .execute()
    ).length
  const sessions = async (did: string) =>
    (
      await db
        .selectFrom('pds_sessions')
        .select('id')
        .where('did', '=', did)
        .execute()
    ).length

  describe.each(SHAPES)('on the %s shape', (shape) => {
    it('suspending the profile ends the app sessions and announces the repo once, and so does lifting it', async () => {
      const { accountId, actorId, did } = await seed(
        `mod-${shape}-suspend`,
        shape
      )
      await database.applyModerationAction({
        targetActorId: actorId,
        accountId,
        action: 'suspend',
        moderatorAccountId: 'moderator'
      })
      expect(await sessions(did)).toBe(0)
      expect(await accountEvents(did)).toBe(1)

      await database.applyModerationAction({
        targetActorId: actorId,
        accountId,
        action: 'unsuspend',
        moderatorAccountId: 'moderator'
      })
      expect(await accountEvents(did)).toBe(2)
    })

    it('disabling the account announces each repo once, though both its actors are listed', async () => {
      const { accountId, actorId, did } = await seed(
        `mod-${shape}-disable`,
        shape
      )
      await database.applyModerationAction({
        targetActorId: actorId,
        accountId,
        action: 'disable',
        moderatorAccountId: 'moderator'
      })
      expect(await sessions(did)).toBe(0)
      expect(await accountEvents(did)).toBe(1)

      await database.applyModerationAction({
        targetActorId: actorId,
        accountId,
        action: 'enable',
        moderatorAccountId: 'moderator'
      })
      expect(await accountEvents(did)).toBe(2)
    })

    // Deleting a merged profile deletes its Bluesky account (decisions,
    // step 3). A never-approved account's repo goes entirely; its Bluesky
    // actor is a Bluesky actor others may have cached, so it is disowned and
    // kept, never deleted with the profile.
    it('rejecting a pending account removes its profile and hosted account, and disowns its Bluesky actor', async () => {
      const { accountId, actorId, did, owner } = await seed(
        `mod-${shape}-reject`,
        shape
      )
      await db
        .updateTable('accounts')
        .set({ approvedAt: null })
        .where('id', '=', accountId)
        .execute()
      // A move-out session kept by the repo's DID after its account row is
      // gone, and a second account still being created for the profile.
      await db.deleteFrom('bluesky_accounts').where('did', '=', did).execute()
      await database.setBlueskySession({ did, session: 'move-out' })
      await db
        .insertInto('pds_pending_accounts')
        .values({
          actorId,
          did: `${did}pending`,
          domain: TEST_DOMAIN,
          handle: `pending-${shape}.pds.${TEST_DOMAIN}`,
          signingKey: 'v1:key',
          plcOperation: '{}'
        })
        .execute()

      expect(await database.rejectPendingAccount({ accountId })).toBe(true)

      expect(await database.getBlueskySession({ did })).toBeNull()
      expect(
        await db
          .selectFrom('pds_pending_accounts')
          .select('did')
          .where('actorId', '=', actorId)
          .execute()
      ).toEqual([])

      expect(await database.getPdsRepo({ did })).toBeNull()
      expect(await database.getActorFromId({ id: actorId })).toBeNull()
      for (const table of [
        'bluesky_accounts',
        'bluesky_follows',
        'bluesky_interactions'
      ] as const) {
        expect(
          await db
            .selectFrom(table)
            .select('actorId')
            .where('actorId', 'in', [actorId, owner])
            .execute()
        ).toEqual([])
      }
      expect(
        await db
          .selectFrom('bluesky_profile_merges')
          .selectAll()
          .where((eb) =>
            eb.or([
              eb('apActorId', '=', actorId),
              eb('blueskyActorId', '=', owner)
            ])
          )
          .execute()
      ).toEqual([])
      expect(
        await db
          .selectFrom('accounts')
          .select('id')
          .where('id', '=', accountId)
          .execute()
      ).toEqual([])
      if (shape === 'new') {
        const blueskyActor = await db
          .selectFrom('actors')
          .select(['id', 'accountId'])
          .where('id', '=', owner)
          .executeTakeFirst()
        expect(blueskyActor).toEqual({ id: owner, accountId: null })
      }
    })
  })

  // A merge row written while the repo is still on the profile (the move in
  // progress, or a row the migration left): the profile's moderation still
  // reaches the repo.
  it('suspending a profile whose repo is still its own while a merge row exists ends the sessions and announces it', async () => {
    const { accountId, actorId, did } = await seed('mod-mixed', 'old')
    const owner = blueskyActorId(did)
    await database.upsertBlueskyActor({ did, handle: 'mod-mixed.bsky.social' })
    await db
      .updateTable('actors')
      .set({ accountId })
      .where('id', '=', owner)
      .execute()
    await db
      .insertInto('bluesky_profile_merges')
      .values({ apActorId: actorId, blueskyActorId: owner, generation: 'g' })
      .execute()

    await database.applyModerationAction({
      targetActorId: actorId,
      accountId,
      action: 'suspend',
      moderatorAccountId: 'moderator'
    })
    expect(await sessions(did)).toBe(0)
    expect(await accountEvents(did)).toBe(1)
  })
})
