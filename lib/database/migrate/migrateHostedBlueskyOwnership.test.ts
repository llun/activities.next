import type { MockInstance } from 'vitest'

import {
  type HostedBlueskyIdentitySnapshot,
  readHostedBlueskyIdentitySnapshot
} from '@/lib/database/domains/blueskyAccount/identitySnapshot'
import { inTransaction } from '@/lib/database/kysely'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  down,
  up
} from '@/migrations/20261129020255_migrate_hosted_bluesky_ownership'

const testDb = createTestDatabase()
const { database, db } = testDb

const DOMAIN = 'upgrade.test'
const PDS = `https://pds.${DOMAIN}`
const didOf = (name: string) => `did:plc:${name.padEnd(24, 'u').slice(0, 24)}`

const DIDS = {
  alpha: didOf('alpha'), // hosted, its Bluesky actor row already exists
  bravo: didOf('bravo'), // hosted, no Bluesky actor row yet
  charlie: didOf('charlie'), // hosted on another served domain's bare handle
  delta: didOf('delta'), // live repo with a handle, no account row
  echo: didOf('echo'), // finished move-out, re-linked through OAuth
  tomb: didOf('tomb'), // tombstone
  legacyTomb: didOf('legacytomb'), // tombstone still on its profile
  foxtrot: didOf('foxtrot'), // outside link, no repo
  holder: didOf('holder'), // unrelated Bluesky actor holding bravo's handle
  golf: didOf('golf'), // its Bluesky actor belongs to another account
  hotel: didOf('hotel'), // its profile has no signing key
  india: didOf('india') // its Bluesky id row holds a signing key
}
const MIGRATED = ['alpha', 'bravo', 'charlie', 'delta'] as const

const actorIdOf = (name: string) => `https://${DOMAIN}/users/${name}`

const createProfile = async (name: string) =>
  database.createAccount({
    email: `${name}@${DOMAIN}`,
    username: name,
    passwordHash: TEST_PASSWORD_HASH,
    domain: DOMAIN,
    privateKey: `priv-${name}`,
    publicKey: `pub-${name}`
  })

const seedRepo = async (
  name: keyof typeof DIDS,
  {
    actorId = actorIdOf(name),
    handle = `${name}.pds.${DOMAIN}`,
    status = 'active' as const
  }: {
    actorId?: string
    handle?: string | null
    status?: 'active' | 'deactivated' | 'deleted'
  } = {}
) => {
  const did = DIDS[name]
  await database.createPdsRepo({
    did,
    actorId,
    domain: DOMAIN,
    signingKey: `v1:ciphertext-${name}`,
    signingKeyDid: `did:key:zQ3sh${name}`,
    rootCid: `bafyroot${name}`,
    rev: `3k${name}`.slice(0, 13),
    status,
    handle,
    plcOperation: JSON.stringify({ name })
  })
  await db
    .insertInto('pds_blocks')
    .values({
      did,
      cid: `bafyblock${name}`,
      bytes: Buffer.from(name),
      repoRev: '3k1'
    })
    .execute()
  await db
    .insertInto('pds_records')
    .values({
      did,
      collection: 'app.bsky.feed.post',
      rkey: '3kpost',
      cid: `bafyrecord${name}`,
      repoRev: '3k1'
    })
    .execute()
  await db
    .insertInto('pds_blobs')
    .values({
      did,
      cid: `bafyblob${name}`,
      mimeType: 'image/png',
      size: 3,
      storageKey: `pds/${name}`
    })
    .execute()
  await db
    .insertInto('pds_record_blobs')
    .values({
      did,
      recordUri: `at://${did}/app.bsky.feed.post/3kpost`,
      blobCid: `bafyblob${name}`
    })
    .execute()
  await db
    .insertInto('pds_preferences')
    .values({ did, preferences: '[]' })
    .execute()
  await database.appendPdsEvent({
    did,
    type: 'commit',
    payload: Buffer.from(name)
  })
  const password = await database.createPdsAppPassword({
    id: `ap-${name}`,
    did,
    name: 'Phone',
    prefix: 'abcd',
    passwordHash: 'hash',
    privileged: false
  })
  await database.createPdsSession({
    id: `s-${name}`,
    did,
    appPasswordId: password.id,
    currentRefreshJti: `jti-${name}`,
    expiresAt: Date.now() + 60_000
  })
}

const seedAccountRow = async (
  name: keyof typeof DIDS,
  {
    authType = 'hosted',
    handle = `${name}.pds.${DOMAIN}`,
    crosspostByDefault = false
  }: {
    authType?: 'hosted' | 'oauth'
    handle?: string
    crosspostByDefault?: boolean
  } = {}
) => {
  const actorId = actorIdOf(name)
  await database.saveBlueskyAccount({
    actorId,
    did: DIDS[name],
    handle,
    pdsUrl: authType === 'hosted' ? PDS : 'https://elsewhere.example',
    authType,
    domainHandle: false,
    crosspostByDefault
  })
  await database.updateBlueskyNotificationsSeenAt({
    actorId,
    seenAt: Date.parse('2026-11-20T10:00:00Z')
  })
  await db
    .updateTable('bluesky_accounts')
    .set({ lastSyncedAt: new Date('2026-11-21T10:00:00Z') })
    .where('actorId', '=', actorId)
    .execute()
}

// What the profile and its DID did and saw: follows, likes and reposts with
// AT-URIs, cross-posts in each state, Home rows and notifications.
const seedActivity = async (name: keyof typeof DIDS) => {
  const actorId = actorIdOf(name)
  const did = DIDS[name]
  const target = blueskyActorId(didOf(`target${name}`))
  await database.createBlueskyFollow({
    actorId,
    targetActorId: target,
    uri: `at://${did}/app.bsky.graph.follow/1`
  })
  for (const kind of ['like', 'repost'] as const) {
    await database.createBlueskyInteraction({
      actorId,
      statusId: `${target}/post/3k${name}`,
      kind,
      uri: `at://${did}/app.bsky.feed.${kind}/1`
    })
  }
  for (const state of ['posted', 'pending', 'failed'] as const) {
    await db
      .insertInto('bluesky_crossposts')
      .values({
        statusId: `${actorId}/statuses/${state}`,
        actorId,
        uri:
          state === 'posted' ? `at://${did}/app.bsky.feed.post/${state}` : null,
        cid: state === 'posted' ? `bafy${state}` : null,
        state,
        attemptId: state === 'pending' ? `attempt-${name}` : null,
        did
      })
      .execute()
  }
  await db
    .insertInto('timelines')
    .values({
      actorId,
      timeline: 'main',
      statusId: `${target}/post/3khome`,
      statusActorId: target
    })
    .execute()
  for (const [index, isRead] of [false, true].entries()) {
    await db
      .insertInto('notifications')
      .values({
        id: `notification-${name}-${index}`,
        actorId,
        type: 'like',
        sourceActorId: target,
        isRead,
        readAt: isRead ? new Date('2026-11-22T10:00:00Z') : null
      })
      .execute()
  }
}

// The rows the migration may re-key, as they stand.
const ownershipRows = async () => ({
  repos: await db
    .selectFrom('pds_repos')
    .select(['did', 'actorId'])
    .orderBy('did')
    .execute(),
  accounts: await db
    .selectFrom('bluesky_accounts')
    .select(['did', 'actorId'])
    .orderBy('did')
    .execute(),
  follows: await db
    .selectFrom('bluesky_follows')
    .select(['actorId', 'uri'])
    .orderBy('uri')
    .execute(),
  interactions: await db
    .selectFrom('bluesky_interactions')
    .select(['actorId', 'uri'])
    .orderBy('uri')
    .execute(),
  owners: await db
    .selectFrom('actors')
    .select(['id', 'accountId', 'username'])
    .where('network', '=', 'bluesky')
    .orderBy('id')
    .execute(),
  merges: await db
    .selectFrom('bluesky_profile_merges')
    .select(['apActorId', 'blueskyActorId', 'generation'])
    .orderBy('apActorId')
    .execute()
})

// What may change: who owns each identity, and the publicId of a Bluesky actor
// row the migration created.
const stable = (snapshot: HostedBlueskyIdentitySnapshot) =>
  Object.fromEntries(
    Object.entries(snapshot.repos).map(([did, value]) => {
      const {
        ownership: _ownership,
        blueskyActorPublicId: _publicId,
        ...rest
      } = value as Record<string, unknown>
      return [did, rest]
    })
  )
const ownershipOf = (snapshot: HostedBlueskyIdentitySnapshot) =>
  Object.fromEntries(
    Object.entries(snapshot.repos).map(([did, value]) => [
      did,
      (value as { ownership: string }).ownership
    ])
  )

const run = (migration: typeof up) => inTransaction(db, (trx) => migration(trx))

describe('20261129020255_migrate_hosted_bluesky_ownership', () => {
  // The migration's per-DID lines.
  let log: MockInstance<(...args: unknown[]) => void>
  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    for (const name of [
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'legacytomb',
      'foxtrot'
    ]) {
      await createProfile(name)
    }

    // alpha: its Bluesky actor row exists, with a post of its own.
    await database.upsertBlueskyActor({
      did: DIDS.alpha,
      handle: `alpha.pds.${DOMAIN}`
    })
    await db
      .insertInto('statuses')
      .values({
        id: `${blueskyActorId(DIDS.alpha)}/post/3kown`,
        actorId: blueskyActorId(DIDS.alpha),
        type: 'Note',
        content: 'From Bluesky',
        network: 'bluesky'
      })
      .execute()
    await seedRepo('alpha')
    await seedAccountRow('alpha', { crosspostByDefault: true })
    await seedActivity('alpha')

    // bravo: another Bluesky row holds the handle its new row needs.
    await database.upsertBlueskyActor({
      did: DIDS.holder,
      handle: `bravo.pds.${DOMAIN}`
    })
    await seedRepo('bravo')
    await seedAccountRow('bravo')
    await seedActivity('bravo')

    await seedRepo('charlie', { handle: 'brand.example' })
    await seedAccountRow('charlie', { handle: 'brand.example' })
    await seedActivity('charlie')

    await seedRepo('delta')
    await seedActivity('delta')

    // echo: the copy left by a finished move-out, the moved DID linked back.
    await seedRepo('echo', { handle: null, status: 'deactivated' })
    await seedAccountRow('echo', {
      authType: 'oauth',
      handle: 'echo.elsewhere.example'
    })
    await seedActivity('echo')

    await seedRepo('tomb', {
      actorId: `deleted:${DIDS.tomb}`,
      status: 'deleted'
    })
    await seedRepo('legacyTomb', {
      actorId: actorIdOf('legacytomb'),
      status: 'deleted'
    })

    await seedAccountRow('foxtrot', {
      authType: 'oauth',
      handle: 'foxtrot.elsewhere.example'
    })
    await seedActivity('foxtrot')
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await testDb.destroy()
  })

  it('moves hosted accounts to their Bluesky actors and back, changing nothing else', async () => {
    const before = await readHostedBlueskyIdentitySnapshot(db)
    const rowsBefore = await ownershipRows()
    const holderId = blueskyActorId(DIDS.holder)
    const alphaPublicId = (
      before.repos[DIDS.alpha] as {
        blueskyActorPublicId: string
      }
    ).blueskyActorPublicId
    expect(alphaPublicId).toEqual(expect.any(String))

    await run(up)
    const after = await readHostedBlueskyIdentitySnapshot(db)
    expect(stable(after)).toEqual(stable(before))
    expect(after.outsideLinks).toEqual(before.outsideLinks)
    expect(after.orphanMerges).toEqual([])
    expect(after.ownedBlueskyActorsWithoutRepo).toEqual([])
    expect(ownershipOf(before)).toEqual({
      [DIDS.alpha]: 'profile',
      [DIDS.bravo]: 'profile',
      [DIDS.charlie]: 'profile',
      [DIDS.delta]: 'profile',
      [DIDS.echo]: 'profile',
      [DIDS.legacyTomb]: `tombstone keyed ${actorIdOf('legacytomb')}`,
      [DIDS.tomb]: 'tombstone'
    })
    expect(ownershipOf(after)).toEqual({
      [DIDS.alpha]: 'bluesky',
      [DIDS.bravo]: 'bluesky',
      [DIDS.charlie]: 'bluesky',
      // Its row is written by the Settings card's repair, as before.
      [DIDS.delta]: 'bluesky-no-account-row',
      [DIDS.echo]: 'profile',
      [DIDS.legacyTomb]: 'tombstone',
      [DIDS.tomb]: 'tombstone'
    })
    // An existing Bluesky actor keeps its publicId; a created one gets one.
    expect(
      (after.repos[DIDS.alpha] as { blueskyActorPublicId: string })
        .blueskyActorPublicId
    ).toBe(alphaPublicId)
    expect(
      (after.repos[DIDS.bravo] as { blueskyActorPublicId: string | null })
        .blueskyActorPublicId
    ).toEqual(expect.any(String))

    // The invariant: repo, account row, follows and interactions on B, which
    // carries the profile's account, one merge row each.
    const rowsAfter = await ownershipRows()
    for (const name of MIGRATED) {
      const owner = blueskyActorId(DIDS[name])
      const { accountId } = await db
        .selectFrom('actors')
        .select('accountId')
        .where('id', '=', actorIdOf(name))
        .executeTakeFirstOrThrow()
      expect(rowsAfter.repos).toContainEqual({
        did: DIDS[name],
        actorId: owner
      })
      expect(rowsAfter.owners).toContainEqual(
        expect.objectContaining({ id: owner, accountId })
      )
      expect(rowsAfter.merges).toContainEqual(
        expect.objectContaining({
          apActorId: actorIdOf(name),
          blueskyActorId: owner
        })
      )
      if (name !== 'delta') {
        expect(rowsAfter.accounts).toContainEqual({
          did: DIDS[name],
          actorId: owner
        })
      }
      expect(
        rowsAfter.follows.filter((row) =>
          row.uri.startsWith(`at://${DIDS[name]}/`)
        )
      ).toEqual([
        { actorId: owner, uri: `at://${DIDS[name]}/app.bsky.graph.follow/1` }
      ])
      expect(
        rowsAfter.interactions
          .filter((row) => row.uri.startsWith(`at://${DIDS[name]}/`))
          .map((row) => row.actorId)
      ).toEqual([owner, owner])
    }
    expect(new Set(rowsAfter.merges.map((row) => row.generation)).size).toBe(4)
    // The unrelated row gave up the handle; the legacy tombstone got its key.
    expect(rowsAfter.owners).toContainEqual(
      expect.objectContaining({ id: holderId, username: DIDS.holder })
    )
    expect(rowsAfter.owners).toContainEqual(
      expect.objectContaining({
        id: blueskyActorId(DIDS.bravo),
        username: `bravo.pds.${DOMAIN}`
      })
    )
    expect(rowsAfter.repos).toContainEqual({
      did: DIDS.legacyTomb,
      actorId: `deleted:${DIDS.legacyTomb}`
    })
    // Readers resolve the owner and the hosting profile both ways.
    expect(
      await database.getBlueskyAccount({ actorId: actorIdOf('alpha') })
    ).toMatchObject({ did: DIDS.alpha, crosspostByDefault: true })
    expect(
      await database.getBlueskyHostingProfileId({
        actorId: blueskyActorId(DIDS.charlie)
      })
    ).toBe(actorIdOf('charlie'))

    // A second up finds nothing to move.
    await run(up)
    expect(await ownershipRows()).toEqual(rowsAfter)

    // down restores the seeded rows, apart from the created Bluesky actor and
    // the legacy tombstone's key.
    await run(down)
    const rowsDown = await ownershipRows()
    expect({
      ...rowsDown,
      repos: rowsDown.repos.filter((row) => row.did !== DIDS.legacyTomb),
      owners: rowsDown.owners.filter(
        (row) =>
          row.id !== blueskyActorId(DIDS.bravo) &&
          row.id !== blueskyActorId(DIDS.charlie) &&
          row.id !== blueskyActorId(DIDS.delta) &&
          row.id !== holderId
      )
    }).toEqual({
      ...rowsBefore,
      repos: rowsBefore.repos.filter((row) => row.did !== DIDS.legacyTomb),
      owners: rowsBefore.owners.filter((row) => row.id !== holderId)
    })
    for (const name of ['bravo', 'charlie', 'delta'] as const) {
      expect(rowsDown.owners).toContainEqual(
        expect.objectContaining({
          id: blueskyActorId(DIDS[name]),
          accountId: null
        })
      )
    }
    const afterDown = await readHostedBlueskyIdentitySnapshot(db)
    expect(stable(afterDown)).toEqual(stable(before))
    expect(afterDown.orphanMerges).toEqual([])
    expect(afterDown.ownedBlueskyActorsWithoutRepo).toEqual([])
    expect(ownershipOf(afterDown)).toEqual({
      ...ownershipOf(before),
      [DIDS.legacyTomb]: 'tombstone'
    })

    // And up again moves them once more, with new generations.
    await run(up)
    const again = await ownershipRows()
    expect({
      ...again,
      merges: again.merges.map(({ generation: _, ...row }) => row)
    }).toEqual({
      ...rowsAfter,
      merges: rowsAfter.merges.map(({ generation: _, ...row }) => row)
    })
    expect(
      again.merges.some((row) =>
        rowsAfter.merges.some((old) => old.generation === row.generation)
      )
    ).toBe(false)
    expect(stable(await readHostedBlueskyIdentitySnapshot(db))).toEqual(
      stable(before)
    )
  })

  it('skips a profile without a signing key, saying why', async () => {
    await createProfile('hotel')
    await db
      .updateTable('actors')
      .set({ privateKey: null })
      .where('id', '=', actorIdOf('hotel'))
      .execute()
    await seedRepo('hotel')
    await seedAccountRow('hotel')
    log.mockClear()

    await run(up)
    expect((await database.getPdsRepo({ did: DIDS.hotel }))?.actorId).toBe(
      actorIdOf('hotel')
    )
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        `${DIDS.hotel}: skipped, its actor is not a local profile`
      )
    )
  })

  it('refuses to own a Bluesky id row that holds a signing key, and rolls back', async () => {
    await createProfile('india')
    await seedRepo('india')
    await seedAccountRow('india')
    await database.upsertBlueskyActor({
      did: DIDS.india,
      handle: `india.pds.${DOMAIN}`
    })
    await db
      .updateTable('actors')
      .set({ privateKey: 'priv-india-bluesky' })
      .where('id', '=', blueskyActorId(DIDS.india))
      .execute()
    const before = await ownershipRows()

    await expect(run(up)).rejects.toThrow(/not a Bluesky actor this account/)
    expect(await ownershipRows()).toEqual(before)
    // Out of the way of the cases below.
    await db.deleteFrom('pds_repos').where('did', '=', DIDS.india).execute()
  })

  // Created Bluesky actor rows get their search documents from the
  // documented reindex, not from the migration (search writers read the
  // current schema, which a migration must not depend on).
  it('documents the search reindex after the upgrade', async () => {
    const { readFile } = await import('node:fs/promises')
    const setup = await readFile(`${process.cwd()}/docs/setup.md`, 'utf8')
    const section = setup.slice(
      setup.indexOf('#### Upgrading hosted Bluesky accounts'),
      setup.indexOf('### Public Endpoint Protection')
    )
    expect(section).toContain('yarn search:reindex')
  })

  it('refuses to move a repo whose Bluesky actor another account owns, and rolls back', async () => {
    await createProfile('golf')
    await seedRepo('golf')
    await seedAccountRow('golf')
    const otherAccount = await createProfile('golf-other')
    await database.upsertBlueskyActor({
      did: DIDS.golf,
      handle: `golf.pds.${DOMAIN}`
    })
    await db
      .updateTable('actors')
      .set({ accountId: otherAccount })
      .where('id', '=', blueskyActorId(DIDS.golf))
      .execute()
    const before = await ownershipRows()

    await expect(run(up)).rejects.toThrow(/not a Bluesky actor this account/)
    expect(await ownershipRows()).toEqual(before)
  })

  it('reads the snapshot without writing', async () => {
    const { inReadOnlyTransaction } =
      await import('@/lib/database/domains/blueskyAccount/identitySnapshot')
    await expect(
      inReadOnlyTransaction(db, (trx) =>
        trx
          .updateTable('pds_repos')
          .set({ handle: 'written.example' })
          .where('did', '=', DIDS.alpha)
          .execute()
      )
    ).rejects.toThrow()
    expect((await database.getPdsRepo({ did: DIDS.alpha }))?.handle).toBe(
      `alpha.pds.${DOMAIN}`
    )
    // The connection takes writes again afterwards.
    await db
      .updateTable('pds_repos')
      .set({ updatedAt: new Date() })
      .where('did', '=', DIDS.alpha)
      .execute()
  })
})
