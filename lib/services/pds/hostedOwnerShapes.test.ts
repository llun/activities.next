import { Secp256k1Keypair } from '@atproto/crypto'
import { NextRequest } from 'next/server'

import { GET as atprotoDid } from '@/app/api/well-known/atproto-did/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  BlueskyHostedAccountInactiveError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { createPdsRepo } from '@/lib/services/pds'
import { requireActiveHostedPrincipal } from '@/lib/services/pds/principal'
import { describePdsRepo } from '@/lib/services/pds/reads'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  mergeHostedBlueskyOwnership,
  splitHostedBlueskyOwnership
} from '@/lib/stub/hostedBlueskyOwnership'
import type { Actor } from '@/lib/types/domain/actor'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn(() => ({
    publish: vi.fn().mockResolvedValue(undefined),
    runsInline: false
  }))
}))
// The bare served domains the atproto-did case below asks for.
vi.mock('@/lib/services/domains/servedDomainSnapshot', async (original) => {
  const { TEST_DOMAIN } = await import('@/lib/stub/const')
  return {
    ...(await original<object>()),
    getServedHostConfig: () => ({
      servedDomains: [`bare-old.${TEST_DOMAIN}`, `bare-new.${TEST_DOMAIN}`]
    }),
    isServedDomainSnapshotFresh: () => true
  }
})
vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: (headers: Headers) => headers.get('host')
}))

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
type Shape = 'old' | 'new'
const SHAPES: Shape[] = ['old', 'new']

// Every reader that decides whether a hosted repo may act, run against the
// old shape (the fediverse profile owns the repo) and the new one (the
// Bluesky actor of the DID owns it, merged with the profile).
describe('hosted Bluesky owner shapes', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone'
    })
  })

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME }
    })
  })

  afterAll(async () => {
    if (originalPdsEnv === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = originalPdsEnv
    await database.destroy()
  })

  // A local profile with a live hosted repo, its `hosted` account row and an
  // app session, in the given shape.
  const seed = async (username: string, shape: Shape) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `ap-priv-${username}`,
      publicKey: `ap-pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    })) as Actor
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.${PDS_HOSTNAME}`
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle,
      pdsUrl: `https://${PDS_HOSTNAME}`,
      authType: 'hosted',
      domainHandle: false,
      crosspostByDefault: false
    })
    const owner =
      shape === 'new'
        ? await mergeHostedBlueskyOwnership(database, db, {
            apActorId: actor.id,
            did
          })
        : await splitHostedBlueskyOwnership(db, { apActorId: actor.id, did })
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
    const agent = await getBlueskyAgent(database, actor)
    if (!agent) throw new Error('No hosted agent')
    return { actor, did, handle, owner, agent }
  }
  type Hosted = Awaited<ReturnType<typeof seed>>

  // What each reader answers for the repo: may it act?
  const readers = async ({ actor, did, handle, owner, agent }: Hosted) => {
    const principal = await requireActiveHostedPrincipal(database, {
      did,
      domain: TEST_DOMAIN
    }).then(
      () => true,
      () => false
    )
    const hostedAgent = await agent
      .get('com.atproto.repo.getRecord', {
        repo: did,
        collection: 'app.bsky.feed.post',
        rkey: 'missing'
      })
      .then(
        () => true,
        (error) => !(error instanceof BlueskyHostedAccountInactiveError)
      )
    const firehose = (
      await database.listPdsEvents({ did, activeReposOnly: true })
    ).some((event) => event.type === 'commit')
    const response = await atprotoDid(
      new NextRequest(`https://${handle}/.well-known/atproto-did`, {
        headers: { host: handle }
      }),
      { params: Promise.resolve({}) }
    )
    const atprotoDidAnswer =
      response.status === 200 && (await response.text()) === did
    const syncList = await database.listBlueskyAccountsToSync()
    // Home rows belong to the profile, never to a merged owner.
    if (owner !== actor.id) expect(syncList).not.toContain(owner)
    return {
      principal,
      hostedAgent,
      firehose,
      atprotoDid: atprotoDidAnswer,
      syncList: syncList.includes(actor.id)
    }
  }
  const ALL_ACTIVE = {
    principal: true,
    hostedAgent: true,
    firehose: true,
    atprotoDid: true,
    syncList: true
  }
  const ALL_INACTIVE = {
    principal: false,
    hostedAgent: false,
    firehose: false,
    atprotoDid: false,
    syncList: false
  }
  const sessionCount = async (did: string) =>
    (
      await db
        .selectFrom('pds_sessions')
        .select('id')
        .where('did', '=', did)
        .execute()
    ).length

  const setAccount = (actor: Actor, values: Record<string, unknown>) =>
    db
      .updateTable('accounts')
      .set(values)
      .where('id', '=', actor.account!.id)
      .execute()

  const setRole = (accountId: string, role: string | null) =>
    db
      .updateTable('accounts')
      .set({ role })
      .where('id', '=', accountId)
      .execute()

  // The shared lifecycle cases. Suspend and disable go through the moderation
  // action, which also ends the repo's app sessions.
  const STATES: {
    name: string
    slug: string
    endsSessions: boolean
    apply: (hosted: Hosted) => Promise<unknown>
  }[] = [
    {
      name: 'the profile is suspended',
      slug: 'suspended',
      endsSessions: true,
      apply: ({ actor }) =>
        database.applyModerationAction({
          targetActorId: actor.id,
          accountId: actor.account!.id,
          action: 'suspend',
          moderatorAccountId: 'moderator'
        })
    },
    {
      name: 'the account is disabled',
      slug: 'disabled',
      endsSessions: true,
      apply: ({ actor }) =>
        database.applyModerationAction({
          targetActorId: actor.id,
          accountId: actor.account!.id,
          action: 'disable',
          moderatorAccountId: 'moderator'
        })
    },
    {
      name: 'the account is unapproved',
      slug: 'unapproved',
      endsSessions: false,
      apply: ({ actor }) => setAccount(actor, { approvedAt: null })
    },
    {
      name: 'the account is unconfirmed',
      slug: 'unconfirmed',
      endsSessions: false,
      apply: ({ actor }) =>
        setAccount(actor, { verificationCode: 'code', emailVerified: false })
    },
    {
      name: 'the profile is scheduled for deletion',
      slug: 'deleting',
      endsSessions: false,
      apply: ({ actor }) =>
        db
          .updateTable('actors')
          .set({ deletionStatus: 'scheduled' })
          .where('id', '=', actor.id)
          .execute()
    }
  ]

  describe.each(SHAPES)('on the %s shape', (shape) => {
    it.each(STATES)(
      'turns the repo off for every reader when $name',
      async ({ slug, endsSessions, apply }) => {
        const hosted = await seed(`shape-${shape}-${slug}`, shape)
        expect(await readers(hosted)).toEqual(ALL_ACTIVE)

        await apply(hosted)

        expect(await readers(hosted)).toEqual(ALL_INACTIVE)
        if (endsSessions) expect(await sessionCount(hosted.did)).toBe(0)
      }
    )
  })

  // A bare served-domain handle is answered while the repo's hosting profile
  // may hold the domain (an active admin on it), whichever actor owns the repo.
  it.each(SHAPES)(
    'answers a bare served-domain handle on the %s shape until its profile loses admin',
    async (shape) => {
      const host = `bare-${shape}.${TEST_DOMAIN}`
      const username = `bare-${shape}`
      const accountId = await database.createAccount({
        email: `${username}@${host}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: host,
        privateKey: `ap-priv-${username}`,
        publicKey: `ap-pub-${username}`
      })
      await setRole(accountId, 'admin')
      const actorId = `https://${host}/users/${username}`
      const did = `did:plc:${`bare${shape}`.padEnd(24, 'b')}`
      await database.createPdsRepo({
        did,
        actorId,
        domain: host,
        handle: host,
        signingKey: 'v1:key',
        signingKeyDid: 'did:key:zQ3shbare',
        status: 'active'
      })
      if (shape === 'new') {
        await mergeHostedBlueskyOwnership(database, db, {
          apActorId: actorId,
          did
        })
      }
      const ask = async () => {
        const response = await atprotoDid(
          new NextRequest(`https://${host}/.well-known/atproto-did`, {
            headers: { host }
          }),
          { params: Promise.resolve({}) }
        )
        return response.status === 200 ? response.text() : response.status
      }
      expect(await ask()).toBe(did)
      await setRole(accountId, null)
      expect(await ask()).toBe(404)
    }
  )

  // A repo without a stored handle is named after its hosting profile.
  it.each(SHAPES)(
    'names a handle-less repo after its profile on the %s shape',
    async (shape) => {
      const username = `nohandle-${shape}`
      await database.createAccount({
        email: `${username}@${TEST_DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: `ap-priv-${username}`,
        publicKey: `ap-pub-${username}`
      })
      const actorId = `https://${TEST_DOMAIN}/users/${username}`
      const did = `did:plc:${`nohandle${shape}`.padEnd(24, 'h')}`
      await database.createPdsRepo({
        did,
        actorId,
        domain: TEST_DOMAIN,
        signingKey: 'v1:key',
        signingKeyDid: 'did:key:zQ3shnohandle',
        status: 'active'
      })
      if (shape === 'new') {
        await mergeHostedBlueskyOwnership(database, db, {
          apActorId: actorId,
          did
        })
      }
      expect(await describePdsRepo(database, { did })).toMatchObject({
        handle: `${username}.${TEST_DOMAIN}`
      })
    }
  )

  // Only a read that needs the hosting profile (a handle-less repo's name)
  // loads it.
  it('reads a repo with a handle without loading any actor', async () => {
    const hosted = await seed('shape-no-actor-read', 'new')
    const getActorFromId = vi.spyOn(database, 'getActorFromId')
    try {
      expect(
        await describePdsRepo(database, { did: hosted.did })
      ).toMatchObject({ handle: hosted.handle })
      expect(getActorFromId).not.toHaveBeenCalled()
    } finally {
      getActorFromId.mockRestore()
    }
  })

  describe('the status loader fails closed', () => {
    it('when the merged profile belongs to another account', async () => {
      const hosted = await seed('shape-split-account', 'new')
      await db
        .insertInto('accounts')
        .values({ id: 'acct-other-owner', email: 'other@test.llun.dev' })
        .execute()
      await db
        .updateTable('actors')
        .set({ accountId: 'acct-other-owner' })
        .where('id', '=', hosted.actor.id)
        .execute()
      expect(await database.getPdsRepoStatusActor({ did: hosted.did })).toBe(
        null
      )
      expect(await readers(hosted)).toEqual(ALL_INACTIVE)
    })

    it('when the merge row names a profile that no longer exists', async () => {
      const hosted = await seed('shape-gone-profile', 'new')
      await db
        .updateTable('bluesky_profile_merges')
        .set({ apActorId: 'https://test.llun.dev/users/gone' })
        .where('blueskyActorId', '=', hosted.owner)
        .execute()
      expect(await database.getPdsRepoStatusActor({ did: hosted.did })).toBe(
        null
      )
      expect(await readers(hosted)).toEqual(ALL_INACTIVE)
    })

    // An account-owned Bluesky actor acts only through a merged profile.
    it('when the Bluesky owner has an account but no merge row', async () => {
      const hosted = await seed('shape-no-merge', 'new')
      await db
        .deleteFrom('bluesky_profile_merges')
        .where('blueskyActorId', '=', hosted.owner)
        .execute()
      expect(await database.getPdsRepoStatusActor({ did: hosted.did })).toBe(
        null
      )
      expect(await readers(hosted)).toEqual(ALL_INACTIVE)
      // Nor is the owner itself listed to sync.
      expect(await database.listBlueskyAccountsToSync()).not.toContain(
        hosted.owner
      )
    })

    it.each(SHAPES)(
      'when the owner has no account (%s shape)',
      async (shape) => {
        const hosted = await seed(`shape-unowned-${shape}`, shape)
        await db
          .updateTable('actors')
          .set({ accountId: null })
          .where('id', '=', hosted.owner)
          .execute()
        expect(await database.getPdsRepoStatusActor({ did: hosted.did })).toBe(
          null
        )
      }
    )

    it('reads the owner state when the owner itself is suspended', async () => {
      const hosted = await seed('shape-owner-suspended', 'new')
      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', hosted.owner)
        .execute()
      expect(await readers(hosted)).toEqual(ALL_INACTIVE)
    })
  })

  it('answers the same status for many repos at once (the repo list)', async () => {
    const old = await seed('shape-batch-old', 'old')
    const merged = await seed('shape-batch-new', 'new')
    await setAccount(merged.actor, { approvedAt: null })
    const statuses = await database.getPdsRepoStatusActors({
      dids: [old.did, merged.did, 'did:plc:nosuchrepo']
    })
    expect(statuses.get(old.did)?.account?.approvedAt).not.toBeNull()
    expect(statuses.get(merged.did)?.account?.approvedAt).toBeNull()
    expect(statuses.has('did:plc:nosuchrepo')).toBe(false)
  })
})
