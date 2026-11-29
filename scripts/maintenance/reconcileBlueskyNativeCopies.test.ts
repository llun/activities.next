import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import { blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  parseArgs,
  reconcileBlueskyNativeCopies
} from './reconcileBlueskyNativeCopies'

vi.mock('@/lib/services/bluesky/appview', () => ({ getPublicPosts: vi.fn() }))
vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))

const POST = 'app.bsky.feed.post'
const HOSTED_DID = `did:plc:${'h'.repeat(24)}`
const LINKED_DID = `did:plc:${'l'.repeat(24)}`
const SUSPENDED_DID = `did:plc:${'s'.repeat(24)}`

const viewOf = (uri: string) => ({
  uri,
  cid: `cid-${uri.split('/').pop()}`,
  author: { did: uri.split('/')[2], handle: 'someone.bsky.social' },
  record: { $type: POST, text: 'A post', createdAt: '2026-11-01T00:00:00Z' },
  indexedAt: '2026-11-01T00:00:00Z'
})

describe('reconcileBlueskyNativeCopies', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const appView = new Map<string, unknown>()
  const uriOf = (did: string, rkey: string) => `at://${did}/${POST}/${rkey}`

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    for (const username of ['scripthosted', 'scriptlinked']) {
      await database.createAccount({
        email: `${username}@${TEST_DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: `priv-${username}`,
        publicKey: `pub-${username}`
      })
    }
    const hostedActorId = `https://${TEST_DOMAIN}/users/scripthosted`
    await database.initializePdsRepo({
      did: HOSTED_DID,
      actorId: hostedActorId,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shscript',
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle: `scripthosted.pds.${TEST_DOMAIN}`,
      blocks: [],
      events: []
    })
    await database.saveBlueskyAccount({
      actorId: hostedActorId,
      did: HOSTED_DID,
      handle: `scripthosted.pds.${TEST_DOMAIN}`,
      pdsUrl: `https://${TEST_DOMAIN}`,
      authType: 'hosted',
      domainHandle: false
    })
    // More than one AppView call's worth of repo posts, one not indexed.
    for (let index = 0; index < 30; index++) {
      const rkey = `3khosted${String(index).padStart(2, '0')}`
      await db
        .insertInto('pds_records')
        .values({
          did: HOSTED_DID,
          collection: POST,
          rkey,
          cid: `cid-${rkey}`,
          repoRev: '1'
        })
        .execute()
      if (index !== 7)
        appView.set(uriOf(HOSTED_DID, rkey), viewOf(uriOf(HOSTED_DID, rkey)))
    }
    await database.deleteBlueskyNativeCopy({
      uri: uriOf(HOSTED_DID, '3khosted03')
    })

    const linkedActorId = `https://${TEST_DOMAIN}/users/scriptlinked`
    await database.saveBlueskyAccount({
      actorId: linkedActorId,
      did: LINKED_DID,
      handle: 'scriptlinked.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    const statusId = `${linkedActorId}/statuses/3klinked`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: linkedActorId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A post'
    })
    await database.claimBlueskyCrosspost({
      statusId,
      actorId: linkedActorId,
      did: LINKED_DID
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({ statusId })
    await database.markBlueskyCrosspostPosted({
      statusId,
      attemptId: attemptId!,
      uri: uriOf(LINKED_DID, '3klinked'),
      cid: 'cid-3klinked'
    })
    appView.set(
      uriOf(LINKED_DID, '3klinked'),
      viewOf(uriOf(LINKED_DID, '3klinked'))
    )
    // A linked account has a stored session, or the Home sync skips it.
    for (const did of [LINKED_DID, SUSPENDED_DID]) {
      await db
        .insertInto('bluesky_sessions')
        .values({ did, session: 'sealed' })
        .execute()
    }

    // A suspended profile is not synced, so its posts are not touched.
    await database.createAccount({
      email: `scriptsuspended@${TEST_DOMAIN}`,
      username: 'scriptsuspended',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-scriptsuspended',
      publicKey: 'pub-scriptsuspended'
    })
    const suspendedId = `https://${TEST_DOMAIN}/users/scriptsuspended`
    await database.saveBlueskyAccount({
      actorId: suspendedId,
      did: SUSPENDED_DID,
      handle: 'scriptsuspended.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    const suspendedStatus = `${suspendedId}/statuses/3ksuspended`
    await database.createNote({
      id: suspendedStatus,
      url: suspendedStatus,
      actorId: suspendedId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A post'
    })
    await database.claimBlueskyCrosspost({
      statusId: suspendedStatus,
      actorId: suspendedId,
      did: SUSPENDED_DID
    })
    const suspendedAttempt = await database.beginBlueskyCrosspostAttempt({
      statusId: suspendedStatus
    })
    await database.markBlueskyCrosspostPosted({
      statusId: suspendedStatus,
      attemptId: suspendedAttempt!,
      uri: uriOf(SUSPENDED_DID, '3ksuspended'),
      cid: 'cid-3ksuspended'
    })
    appView.set(
      uriOf(SUSPENDED_DID, '3ksuspended'),
      viewOf(uriOf(SUSPENDED_DID, '3ksuspended'))
    )
    await db
      .updateTable('actors')
      .set({ suspendedAt: new Date() })
      .where('id', '=', suspendedId)
      .execute()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.mocked(isBlueskyAllowed).mockReset().mockResolvedValue(true)
    vi.mocked(getPublicPosts)
      .mockReset()
      .mockImplementation(async (uris) => {
        expect(uris.length).toBeLessThanOrEqual(25)
        return uris.flatMap((uri) =>
          appView.has(uri) ? [appView.get(uri)] : []
        )
      })
  })

  const statusCount = async () =>
    Number(
      (
        await db
          .selectFrom('statuses')
          .select((eb) => eb.fn.countAll().as('count'))
          .where('network', '=', 'bluesky')
          .executeTakeFirstOrThrow()
      ).count
    )

  it('is a dry run by default', () => {
    expect(parseArgs([])).toEqual({ apply: false })
    expect(parseArgs(['--apply'])).toEqual({ apply: true })
    expect(() => parseArgs(['--force'])).toThrow()
  })

  it('does nothing while the server does not allow Bluesky', async () => {
    vi.mocked(isBlueskyAllowed).mockResolvedValue(false)
    const summary = await reconcileBlueskyNativeCopies({
      database,
      db,
      pauseMs: 0,
      apply: true,
      log: () => undefined
    })
    expect(summary).toEqual({})
    expect(getPublicPosts).not.toHaveBeenCalled()
  })

  it('reports a failed AppView call for its batch and goes on, pausing between calls', async () => {
    vi.mocked(getPublicPosts).mockRejectedValueOnce(new Error('rate limited'))
    const started = Date.now()
    const summary = await reconcileBlueskyNativeCopies({
      database,
      db,
      pauseMs: 40,
      apply: false,
      log: () => undefined
    })
    // Three calls: the first hosted batch fails, the second and the linked
    // one answer.
    expect(getPublicPosts).toHaveBeenCalledTimes(3)
    expect(Date.now() - started).toBeGreaterThanOrEqual(80)
    expect(summary['AppView error']).toBe(25)
    expect(summary['would store']).toBe(5)
    expect(await statusCount()).toBe(0)
  })

  it('reports without writing, stores with --apply, and changes nothing on a second run', async () => {
    const lines: string[] = []
    const dry = await reconcileBlueskyNativeCopies({
      database,
      db,
      pauseMs: 0,
      apply: false,
      log: (line) => lines.push(line)
    })
    expect(dry).toEqual({
      tombstoned: 1,
      'would store': 29,
      'not returned by the AppView': 1
    })
    expect(lines).toContain(`tombstoned: ${uriOf(HOSTED_DID, '3khosted03')}`)
    expect(lines).toContain(
      `not returned by the AppView: ${uriOf(HOSTED_DID, '3khosted07')}`
    )
    expect(await statusCount()).toBe(0)

    const applied = await reconcileBlueskyNativeCopies({
      database,
      db,
      pauseMs: 0,
      apply: true,
      log: () => undefined
    })
    expect(applied).toEqual({
      tombstoned: 1,
      stored: 29,
      'not returned by the AppView': 1
    })
    expect(await statusCount()).toBe(29)
    expect(
      await database.getStatus({
        statusId: blueskyPostId(LINKED_DID, '3klinked')
      })
    ).not.toBeNull()

    const again = await reconcileBlueskyNativeCopies({
      database,
      db,
      pauseMs: 0,
      apply: true,
      log: () => undefined
    })
    expect(again).toEqual({
      tombstoned: 1,
      'already stored': 29,
      'not returned by the AppView': 1
    })
    expect(await statusCount()).toBe(29)
  })
})
