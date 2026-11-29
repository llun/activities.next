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

  // Blocks and mutes stay per network; an admin's moderation of the profile
  // reaches its merged Bluesky actor, which has none of its own.
  it('reports the merged profile’s moderation for its Bluesky actor, field by field', async () => {
    const { actorId, owner } = await seed('mod-states', 'new')
    const stranger = blueskyActorId('did:plc:moderationstrangerzzzzz')
    await database.upsertBlueskyActor({
      did: 'did:plc:moderationstrangerzzzzz',
      handle: 'stranger.bsky.social'
    })
    expect(
      await database.getModerationStatesForActors({
        actorIds: [actorId, owner, stranger]
      })
    ).toEqual(new Map())

    await database.setActorSuspended({ actorId, suspended: true })
    const suspended = await database.getModerationStatesForActors({
      actorIds: [owner, stranger]
    })
    expect([...suspended.keys()]).toEqual([owner])
    expect(suspended.get(owner)?.suspendedAt).toEqual(expect.any(Number))

    // Field by field: a milder state of the Bluesky actor's own never masks
    // the profile's suspension.
    await database.setActorSilenced({ actorId: owner, silenced: true })
    expect(
      await database.getModerationStatesForActors({ actorIds: [owner] })
    ).toEqual(
      new Map([
        [
          owner,
          {
            suspendedAt: expect.any(Number),
            silencedAt: expect.any(Number),
            sensitizedAt: null
          }
        ]
      ])
    )
    await database.setActorSuspended({ actorId, suspended: false })
    await database.setActorSilenced({ actorId: owner, silenced: false })

    // The Bluesky actor's own value of a field is kept beside the profile's
    // other fields.
    await database.setActorSilenced({ actorId, silenced: true })
    await database.setActorSensitized({ actorId: owner, sensitized: true })
    expect(
      await database.getModerationStatesForActors({ actorIds: [owner] })
    ).toEqual(
      new Map([
        [
          owner,
          {
            suspendedAt: null,
            silencedAt: expect.any(Number),
            sensitizedAt: expect.any(Number)
          }
        ]
      ])
    )

    // The sensitive flag is not inherited: nothing reads it for a Bluesky
    // post.
    await database.setActorSensitized({ actorId: owner, sensitized: false })
    await database.setActorSensitized({ actorId, sensitized: true })
    expect(
      (await database.getModerationStatesForActors({ actorIds: [owner] })).get(
        owner
      )?.sensitizedAt
    ).toBeNull()
    await database.setActorSensitized({ actorId, sensitized: false })
    await database.setActorSensitized({ actorId: owner, sensitized: true })

    // A split ends it.
    await database.setActorSensitized({ actorId: owner, sensitized: false })
    await db
      .deleteFrom('bluesky_profile_merges')
      .where('apActorId', '=', actorId)
      .execute()
    expect(
      await database.getModerationStatesForActors({ actorIds: [owner] })
    ).toEqual(new Map())
  })

  it('reports an outside-linked profile’s moderation for the Bluesky actor of its DID, and only while it holds it', async () => {
    const link = async (username: string, did: string) => {
      await database.createAccount({
        email: `${username}@${TEST_DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: `priv-${username}`,
        publicKey: `pub-${username}`
      })
      const actorId = `https://${TEST_DOMAIN}/users/${username}`
      await database.saveBlueskyAccount({
        actorId,
        did,
        handle: `${username}.bsky.social`,
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      return actorId
    }
    const linkedDid = 'did:plc:modlinkedqqqqqqqqqqqqqqq'
    const otherDid = 'did:plc:modotherlinkqqqqqqqqqqqq'
    const strayDid = 'did:plc:modstrayqqqqqqqqqqqqqqqq'
    const linked = await link('mod-linked', linkedDid)
    await link('mod-other-linked', otherDid)
    for (const did of [linkedDid, otherDid, strayDid]) {
      await database.upsertBlueskyActor({ did, handle: `${did}.test` })
    }
    const ids = [linkedDid, otherDid, strayDid].map(blueskyActorId)

    await database.setActorSuspended({ actorId: linked, suspended: true })
    const states = await database.getModerationStatesForActors({
      actorIds: ids
    })
    // Another profile's DID and a DID nobody here holds inherit nothing.
    expect([...states.keys()]).toEqual([blueskyActorId(linkedDid)])
    expect(states.get(blueskyActorId(linkedDid))?.suspendedAt).toEqual(
      expect.any(Number)
    )

    // Unlinked, the Bluesky actor answers for itself again.
    await database.deleteBlueskyAccount({ actorId: linked })
    expect(
      await database.getModerationStatesForActors({ actorIds: ids })
    ).toEqual(new Map())
  })

  it('reads the merges only when a Bluesky actor is asked for', async () => {
    const { actorId } = await seed('mod-fediverse', 'new')
    const statements = await testDb.captureQueries(() =>
      database.getModerationStatesForActors({ actorIds: [actorId] })
    )
    expect(statements).toHaveLength(1)
  })
})
