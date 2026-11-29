import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { CounterKey } from '@/lib/database/utils/counter'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// A hosted account's Bluesky identity is an actor row with the owner's
// accountId but no signing key. Every query that means "a profile this server
// hosts" must leave it out, as it leaves out any other Bluesky actor.
describe('an account-owned Bluesky actor is not a local profile', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const DOMAIN = 'llun.test'
  const ACCOUNT_ID = 'acct-maya'
  const LOCAL_ID = `https://${DOMAIN}/users/maya`
  let blueskyActorId: string
  let blueskyStatusId: string

  const counterValue = async (id: string) =>
    Number(
      (
        await db
          .selectFrom('counters')
          .select('value')
          .where('id', '=', id)
          .executeTakeFirst()
      )?.value ?? 0
    )
  const setCounter = (id: string, value: number) =>
    db
      .insertInto('counters')
      .values({ id, value, createdAt: new Date(), updatedAt: new Date() })
      .onConflict((oc) => oc.column('id').doUpdateSet({ value }))
      .execute()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    // An admin account that is still pending approval, so the one fixture
    // serves the admin-contact, pending and local lists.
    await db
      .insertInto('accounts')
      .values({ id: ACCOUNT_ID, email: 'maya@llun.test', role: 'admin' })
      .execute()
    await db
      .insertInto('actors')
      .values({
        id: LOCAL_ID,
        username: 'maya',
        domain: DOMAIN,
        accountId: ACCOUNT_ID,
        publicKey: 'public-key',
        privateKey: 'private-key',
        settings: JSON.stringify({
          followersUrl: `${LOCAL_ID}/followers`,
          inboxUrl: `${LOCAL_ID}/inbox`,
          sharedInboxUrl: `https://${DOMAIN}/inbox`
        }),
        createdAt: new Date(2_000_000),
        updatedAt: new Date(2_000_000)
      })
      .execute()
    const owned = await storeOwnedBlueskyActor(database, db, {
      key: 'mayahosted',
      accountId: ACCOUNT_ID
    })
    blueskyActorId = owned.actorId
    blueskyStatusId = owned.statusId
    // Older than the local profile, so "the account's first actor" and "the
    // earliest admin actor" would pick it without the local filter.
    await db
      .updateTable('actors')
      .set({ createdAt: new Date(1_000_000) })
      .where('id', '=', blueskyActorId)
      .execute()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('is not one of the account actors (switcher, session, OAuth, /api/v1/actors)', async () => {
    const actors = await database.getActorsForAccount({ accountId: ACCOUNT_ID })
    expect(actors.map((actor) => actor.id)).toEqual([LOCAL_ID])
  })

  it('is never the actor found by the account e-mail', async () => {
    // The Bluesky row is stored before the profile, so an unordered,
    // unfiltered read would find it first.
    await db
      .insertInto('accounts')
      .values({
        id: 'acct-email',
        email: 'sam@llun.test',
        approvedAt: new Date(1_000_000)
      })
      .execute()
    await storeOwnedBlueskyActor(database, db, {
      key: 'emailowned',
      accountId: 'acct-email'
    })
    const samId = `https://${DOMAIN}/users/sam`
    await db
      .insertInto('actors')
      .values({
        id: samId,
        username: 'sam',
        domain: DOMAIN,
        accountId: 'acct-email',
        publicKey: 'public-key',
        privateKey: 'private-key',
        settings: JSON.stringify({
          followersUrl: `${samId}/followers`,
          inboxUrl: `${samId}/inbox`,
          sharedInboxUrl: `https://${DOMAIN}/inbox`
        }),
        createdAt: new Date(3_000_000),
        updatedAt: new Date(3_000_000)
      })
      .execute()

    const actor = await database.getActorFromEmail({ email: 'sam@llun.test' })
    expect(actor?.id).toBe(samId)
  })

  it('is not listed under its account in Admin', async () => {
    const result = await database.getAccountWithActors({
      accountId: ACCOUNT_ID
    })
    expect(result?.actors.map((actor) => actor.id)).toEqual([LOCAL_ID])
  })

  it('is not in the account export', async () => {
    const actors = await database.getAccountExportActors({
      accountId: ACCOUNT_ID
    })
    expect(actors.map((actor) => actor.id)).toEqual([LOCAL_ID])
  })

  it('is in the Admin › Accounts remote list, never the local or pending one', async () => {
    const ids = async (
      params: Parameters<typeof database.getAdminAccounts>[0]
    ) =>
      (await database.getAdminAccounts(params)).map((record) => record.actor.id)
    expect(await ids({ local: true })).toContain(LOCAL_ID)
    expect(await ids({ local: true })).not.toContain(blueskyActorId)
    expect(await ids({ pending: true })).toEqual([LOCAL_ID])
    expect(await ids({ remote: true })).toContain(blueskyActorId)
    expect(await ids({ remote: true })).not.toContain(LOCAL_ID)
  })

  // Decision: the Bluesky actor stays out of Admin › Accounts for now. Every
  // filter that reads the account must leave it out, whatever its account's
  // state, and its admin record shows no account.
  describe('Admin › Accounts account filters', () => {
    const adminIds = async (
      params: Parameters<typeof database.getAdminAccounts>[0]
    ) =>
      (await database.getAdminAccounts(params)).map((record) => record.actor.id)
    let activeOwnedId: string
    let disabledOwnedId: string

    beforeAll(async () => {
      await db
        .insertInto('accounts')
        .values([
          {
            id: 'acct-active',
            email: 'active@llun.test',
            approvedAt: new Date(1_000_000)
          },
          {
            id: 'acct-disabled',
            email: 'disabled@llun.test',
            approvedAt: new Date(1_000_000),
            disabledAt: new Date(1_500_000)
          }
        ])
        .execute()
      activeOwnedId = (
        await storeOwnedBlueskyActor(database, db, {
          key: 'adminactive',
          accountId: 'acct-active'
        })
      ).actorId
      disabledOwnedId = (
        await storeOwnedBlueskyActor(database, db, {
          key: 'admindisabled',
          accountId: 'acct-disabled'
        })
      ).actorId
      await db
        .insertInto('sessions')
        .values({
          id: 'session-maya',
          accountId: ACCOUNT_ID,
          actorId: LOCAL_ID,
          token: 'session-maya-token',
          ipAddress: '192.0.2.10'
        })
        .execute()
    })

    it('active', async () => {
      expect(await adminIds({ active: true })).not.toContain(activeOwnedId)
    })

    it('disabled', async () => {
      expect(await adminIds({ disabled: true })).not.toContain(disabledOwnedId)
    })

    it('staff', async () => {
      const ids = await adminIds({ staff: true })
      expect(ids).toContain(LOCAL_ID)
      expect(ids).not.toContain(blueskyActorId)
    })

    it('email', async () => {
      const ids = await adminIds({ email: 'maya@llun' })
      expect(ids).toContain(LOCAL_ID)
      expect(ids).not.toContain(blueskyActorId)
    })

    it('ip', async () => {
      const ids = await adminIds({ ip: '192.0.2.10' })
      expect(ids).toContain(LOCAL_ID)
      expect(ids).not.toContain(blueskyActorId)
    })

    it('its admin record shows no account', async () => {
      expect(
        (await database.getAdminAccount({ actorId: blueskyActorId }))?.account
      ).toBeNull()
      const records = await database.getAdminAccountRecords({
        actorIds: [blueskyActorId, LOCAL_ID]
      })
      const accountOf = (id: string) =>
        records.find((record) => record.actor.id === id)?.account?.id ?? null
      expect(accountOf(blueskyActorId)).toBeNull()
      expect(accountOf(LOCAL_ID)).toBe(ACCOUNT_ID)
      const remote = await database.getAdminAccounts({ remote: true })
      expect(
        remote.find((record) => record.actor.id === blueskyActorId)?.account
      ).toBeNull()
    })
  })

  it('keeps a keyed accountless signer on another domain in the remote list, not the local and pending lists', async () => {
    const signerId = 'https://second.llun.test/users/__instance__'
    await db
      .insertInto('actors')
      .values({
        id: signerId,
        username: '__instance__',
        domain: 'second.llun.test',
        accountId: null,
        publicKey: 'public-key',
        privateKey: 'private-key',
        settings: JSON.stringify({
          followersUrl: `${signerId}/followers`,
          inboxUrl: `${signerId}/inbox`,
          sharedInboxUrl: 'https://second.llun.test/inbox'
        }),
        createdAt: new Date(2_500_000),
        updatedAt: new Date(2_500_000)
      })
      .execute()
    try {
      for (const params of [{ local: true }, { pending: true }]) {
        const ids = (await database.getAdminAccounts(params)).map(
          (record) => record.actor.id
        )
        expect(ids).toContain(LOCAL_ID)
        expect(ids).not.toContain(signerId)
      }
      const remoteIds = (await database.getAdminAccounts({ remote: true })).map(
        (record) => record.actor.id
      )
      expect(remoteIds).toContain(signerId)
    } finally {
      await db.deleteFrom('actors').where('id', '=', signerId).execute()
    }
  })

  it('is never the instance contact account', async () => {
    expect(await database.getInstanceAdminActorId()).toBe(LOCAL_ID)
  })

  it('is not counted as an active local user', async () => {
    await setCounter(CounterKey.nodeinfoComputedAt(), 0)
    const stats = await database.getNodeInfoStats()
    expect(stats.activeMonth).toBe(0)
    expect(stats.activeHalfyear).toBe(0)
  })

  it('is not in the profile directory', async () => {
    for (const local of [true, false]) {
      const actors = await database.getLocalMastodonActors({
        localDomain: DOMAIN,
        local
      })
      expect(actors.map((actor) => actor.url)).not.toContain(blueskyActorId)
    }
  })

  it('authors statuses that are not local', async () => {
    const step = await database.getStatusThreadStep({
      statusId: blueskyStatusId
    })
    expect(step?.isLocalActor).toBe(false)

    const status = await database.getStatus({
      statusId: blueskyStatusId,
      withReplies: false
    })
    expect(status?.isLocalActor).toBe(false)

    const repostId = `${blueskyActorId}/post/repost`
    const created = await database.createAnnounce({
      id: repostId,
      actorId: blueskyActorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: blueskyStatusId
    })
    expect(created?.isLocalActor).toBe(false)
    const repost = await database.getStatus({
      statusId: repostId,
      withReplies: false
    })
    expect(repost?.isLocalActor).toBe(false)
  })

  it('never moves the local post count when it posts or deletes', async () => {
    await setCounter(CounterKey.nodeinfoLocalPosts(), 10)
    const noteId = `${blueskyActorId}/post/counted`
    const note = await database.createNote({
      id: noteId,
      url: noteId,
      actorId: blueskyActorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A Bluesky post'
    })
    expect(note.isLocalActor).toBe(false)
    expect(await counterValue(CounterKey.nodeinfoLocalPosts())).toBe(10)

    await database.deleteStatus({ statusId: noteId })
    expect(await counterValue(CounterKey.nodeinfoLocalPosts())).toBe(10)
  })

  it('never moves the user counts when its row is deleted', async () => {
    const gone = await storeOwnedBlueskyActor(database, db, {
      key: 'mayagone',
      accountId: ACCOUNT_ID
    })
    await setCounter(CounterKey.nodeinfoTotalUsers(), 3)
    await setCounter(CounterKey.serviceTotalActors(), 4)
    await setCounter(CounterKey.nodeinfoLocalPosts(), 10)

    await database.deleteActorData({ actorId: gone.actorId })

    expect(await database.getActorFromId({ id: gone.actorId })).toBeNull()
    expect(await counterValue(CounterKey.nodeinfoTotalUsers())).toBe(3)
    expect(await counterValue(CounterKey.serviceTotalActors())).toBe(4)
    expect(await counterValue(CounterKey.nodeinfoLocalPosts())).toBe(10)
  })
})
