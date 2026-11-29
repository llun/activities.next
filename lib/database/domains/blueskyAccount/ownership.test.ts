import {
  endHostedOwnership,
  establishHostedOwnership
} from '@/lib/database/domains/blueskyAccount/ownership'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'

// Writing the new ownership shape: a hosted DID's Bluesky actor (B) owns its
// repo and carries the account of the profile (A) it is merged with.
describe('hosted Bluesky ownership writers', () => {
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
      .padEnd(24, 'w')
      .slice(0, 24)}`

  const createProfile = async (username: string) => {
    const accountId = await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return { accountId, actorId: `https://${TEST_DOMAIN}/users/${username}` }
  }

  const initialize = (did: string, actorId: string, handle: string) =>
    database.initializePdsRepo({
      did,
      actorId,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shownership',
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle,
      blocks: [],
      events: []
    })

  const stateOf = async (did: string) => {
    const owner = blueskyActorId(did)
    const repo = await database.getPdsRepo({ did })
    const ownerRow = await db
      .selectFrom('actors')
      .select(['accountId', 'username'])
      .where('id', '=', owner)
      .executeTakeFirst()
    const merges = await db
      .selectFrom('bluesky_profile_merges')
      .select(['apActorId', 'generation'])
      .where('blueskyActorId', '=', owner)
      .execute()
    return {
      repoActorId: repo?.actorId ?? null,
      ownerAccountId: ownerRow?.accountId ?? null,
      ownerUsername: ownerRow?.username ?? null,
      merges
    }
  }

  it('creates the repo owned by the Bluesky actor of the DID, merged with the profile', async () => {
    const { accountId, actorId } = await createProfile('own-create')
    const did = didOf('owncreate')
    const handle = `own-create.pds.${TEST_DOMAIN}`
    await initialize(did, actorId, handle)

    const state = await stateOf(did)
    expect(state).toMatchObject({
      repoActorId: blueskyActorId(did),
      ownerAccountId: accountId,
      ownerUsername: handle,
      merges: [{ apActorId: actorId }]
    })
    expect(await database.getBlueskyOwnerActorId({ actorId })).toBe(
      blueskyActorId(did)
    )
    expect(
      await database.getBlueskyHostingProfileId({
        actorId: blueskyActorId(did)
      })
    ).toBe(actorId)
  })

  it('leaves no merge row or owned actor when the repo insert fails', async () => {
    const { actorId: firstId } = await createProfile('own-taken-a')
    const { actorId } = await createProfile('own-taken-b')
    const handle = `own-taken.pds.${TEST_DOMAIN}`
    await initialize(didOf('owntakena'), firstId, handle)

    // A live repo already holds the handle: the insert after the ownership
    // fails and takes the ownership with it.
    const did = didOf('owntakenb')
    await expect(initialize(did, actorId, handle)).rejects.toThrow()
    expect(await stateOf(did)).toEqual({
      repoActorId: null,
      ownerAccountId: null,
      ownerUsername: null,
      merges: []
    })
  })

  it('is idempotent for the same pair and refuses any other', async () => {
    const { actorId } = await createProfile('own-again')
    const did = didOf('ownagain')
    await establishHostedOwnership(db, {
      did,
      apActorId: actorId,
      handle: null
    })
    const first = await stateOf(did)
    // A handle-less identity takes its DID as username.
    expect(first.ownerUsername).toBe(did)

    await establishHostedOwnership(db, {
      did,
      apActorId: actorId,
      handle: null
    })
    expect(await stateOf(did)).toEqual(first)

    // The same DID for another profile, a second DID for the same profile
    // while the first has a live repo, and a profile that is not local.
    const { actorId: otherId } = await createProfile('own-again-other')
    await expect(
      establishHostedOwnership(db, { did, apActorId: otherId, handle: null })
    ).rejects.toThrow()
    await database.createPdsRepo({
      did,
      actorId: blueskyActorId(did),
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shagain'
    })
    await expect(
      establishHostedOwnership(db, {
        did: didOf('ownagainsecond'),
        apActorId: actorId,
        handle: null
      })
    ).rejects.toThrow()
    await expect(
      establishHostedOwnership(db, {
        did: didOf('ownremote'),
        apActorId: blueskyActorId(didOf('ownremoteprofile')),
        handle: null
      })
    ).rejects.toThrow()
  })

  it('replaces a merge an older delete left behind once its repo is gone', async () => {
    const { accountId, actorId } = await createProfile('own-stale')
    const stale = didOf('ownstale')
    await establishHostedOwnership(db, {
      did: stale,
      apActorId: actorId,
      handle: null
    })
    const did = didOf('ownstalenew')
    await establishHostedOwnership(db, {
      did,
      apActorId: actorId,
      handle: null
    })
    expect(await stateOf(stale)).toMatchObject({
      ownerAccountId: null,
      merges: []
    })
    expect(await stateOf(did)).toMatchObject({
      ownerAccountId: accountId,
      merges: [{ apActorId: actorId }]
    })
  })

  it('ends ownership, handing a live repo back to the profile and leaving a tombstone', async () => {
    const { actorId } = await createProfile('own-end')
    const moved = didOf('ownendmoved')
    await initialize(moved, actorId, `own-end.pds.${TEST_DOMAIN}`)
    await endHostedOwnership(db, { did: moved })
    // A copy left after a move-out: back on the profile, which still finds it.
    expect(await stateOf(moved)).toMatchObject({
      repoActorId: actorId,
      ownerAccountId: null,
      merges: []
    })
    expect((await database.getPdsRepo({ actorId }))?.did).toBe(moved)

    const { actorId: deletedId } = await createProfile('own-end-deleted')
    const deleted = didOf('ownenddeleted')
    await initialize(deleted, deletedId, `own-end-deleted.pds.${TEST_DOMAIN}`)
    await database.updatePdsRepoStatus({ did: deleted, status: 'deleted' })
    await endHostedOwnership(db, { did: deleted })
    expect(await stateOf(deleted)).toMatchObject({
      repoActorId: `deleted:${deleted}`,
      ownerAccountId: null,
      merges: []
    })

    // The old shape has nothing to end.
    await expect(
      endHostedOwnership(db, { did: didOf('ownendnothing') })
    ).resolves.toBeUndefined()
  })

  it('ends ownership on a hosted delete even when the account row is gone', async () => {
    const { actorId } = await createProfile('own-norow')
    const did = didOf('ownnorow')
    await initialize(did, actorId, `own-norow.pds.${TEST_DOMAIN}`)
    await database.updatePdsRepoStatus({ did, status: 'deleted' })
    expect(
      await database.deleteBlueskyAccount({ actorId, hostedDid: did })
    ).toBe(false)
    expect(await stateOf(did)).toMatchObject({
      ownerAccountId: null,
      merges: []
    })
  })

  it('refuses an outside link for a merged profile, and keeps its hosted row', async () => {
    const { actorId } = await createProfile('own-link')
    const did = didOf('ownlink')
    const handle = `own-link.pds.${TEST_DOMAIN}`
    await initialize(did, actorId, handle)
    const hosted = {
      actorId,
      did,
      handle,
      pdsUrl: `https://pds.${TEST_DOMAIN}`,
      domainHandle: false
    }
    expect(
      await database.saveBlueskyAccount({ ...hosted, authType: 'hosted' })
    ).toBe('saved')
    await expect(
      database.saveBlueskyAccount({
        ...hosted,
        did: 'did:plc:ownlinkoutsidezzzzzzzzz',
        authType: 'oauth'
      })
    ).rejects.toThrow(/merged with a hosted Bluesky account/)
    expect(await database.getBlueskyAccount({ actorId })).toMatchObject({
      actorId: blueskyActorId(did),
      did,
      authType: 'hosted'
    })
  })
})
