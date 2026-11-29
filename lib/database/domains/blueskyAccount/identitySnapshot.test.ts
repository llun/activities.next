import { sql } from 'kysely'

import {
  inReadOnlyTransaction,
  readHostedBlueskyIdentitySnapshot
} from '@/lib/database/domains/blueskyAccount/identitySnapshot'
import { inTransaction } from '@/lib/database/kysely'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'

// The snapshot names every way a hosted identity can fall short of the
// ownership invariant, and reads without writing.
describe('hosted Bluesky identity snapshot', () => {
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
      .padEnd(24, 'n')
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

  const createHosted = async (username: string) => {
    const actorId = await createProfile(username)
    const did = didOf(username)
    const handle = `${username}.pds.${TEST_DOMAIN}`
    await database.initializePdsRepo({
      did,
      actorId,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shsnapshot',
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle,
      blocks: [],
      events: []
    })
    await database.saveBlueskyAccount({
      actorId,
      did,
      handle,
      pdsUrl: `https://pds.${TEST_DOMAIN}`,
      authType: 'hosted',
      domainHandle: false
    })
    return { actorId, did }
  }

  const ownership = async (did: string) =>
    (
      (await readHostedBlueskyIdentitySnapshot(db)).repos[did] as {
        ownership: string
      }
    ).ownership

  it('reports bluesky only while the whole invariant holds', async () => {
    const { did } = await createHosted('snap-whole')
    expect(await ownership(did)).toBe('bluesky')

    await db
      .updateTable('actors')
      .set({ accountId: null })
      .where('id', '=', blueskyActorId(did))
      .execute()
    expect(await ownership(did)).toBe('broken: owner has no account')

    const { did: rowless } = await createHosted('snap-rowless')
    await db.deleteFrom('bluesky_accounts').where('did', '=', rowless).execute()
    expect(await ownership(rowless)).toBe('bluesky-no-account-row')

    const { did: keyed } = await createHosted('snap-keyed')
    await db
      .updateTable('actors')
      .set({ privateKey: 'priv-keyed-owner' })
      .where('id', '=', blueskyActorId(keyed))
      .execute()
    expect(await ownership(keyed)).toBe(
      'broken: owner is not a keyless Bluesky actor'
    )
  })

  it('names a tombstone that is not keyed deleted:<did>', async () => {
    const actorId = await createProfile('snap-tomb')
    const did = didOf('snaptomb')
    await database.createPdsRepo({
      did,
      actorId,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: 'did:key:zQ3shtomb',
      status: 'deleted'
    })
    expect(await ownership(did)).toBe(`tombstone keyed ${actorId}`)
  })

  it('lists merge rows and owned Bluesky actors with no live repo', async () => {
    const actorId = await createProfile('snap-orphan')
    const owner = blueskyActorId(didOf('snaporphan'))
    await database.upsertBlueskyActor({
      did: didOf('snaporphan'),
      handle: 'snap-orphan.example'
    })
    const { accountId } = await db
      .selectFrom('actors')
      .select('accountId')
      .where('id', '=', actorId)
      .executeTakeFirstOrThrow()
    await db
      .updateTable('actors')
      .set({ accountId })
      .where('id', '=', owner)
      .execute()
    await db
      .insertInto('bluesky_profile_merges')
      .values({ apActorId: actorId, blueskyActorId: owner, generation: 'g' })
      .execute()

    const snapshot = await readHostedBlueskyIdentitySnapshot(db)
    expect(snapshot.orphanMerges).toContainEqual({
      apActorId: actorId,
      blueskyActorId: owner
    })
    expect(snapshot.ownedBlueskyActorsWithoutRepo).toContain(owner)
  })

  it('refuses to run inside an open transaction', async () => {
    await expect(
      inTransaction(db, (trx) => readHostedBlueskyIdentitySnapshot(trx))
    ).rejects.toThrow(/its own transaction/)
  })

  it.runIf(testDb.backend === 'sqlite')(
    'puts back the connection’s query_only setting',
    async () => {
      const queryOnly = async () =>
        Number(
          (await sql<{ query_only: number }>`pragma query_only`.execute(db))
            .rows[0]?.query_only
        )
      await sql`pragma query_only = 1`.execute(db)
      try {
        await inReadOnlyTransaction(db, async () => undefined)
        expect(await queryOnly()).toBe(1)
      } finally {
        await sql`pragma query_only = 0`.execute(db)
      }
      await inReadOnlyTransaction(db, async () => undefined)
      expect(await queryOnly()).toBe(0)
    }
  )

  it.runIf(testDb.backend === 'pg')(
    'reads in one repeatable-read, read-only transaction',
    async () => {
      const level = await inReadOnlyTransaction(db, async (trx) => ({
        isolation: (
          await sql<{
            transaction_isolation: string
          }>`show transaction_isolation`.execute(trx)
        ).rows[0]?.transaction_isolation,
        readOnly: (
          await sql<{
            transaction_read_only: string
          }>`show transaction_read_only`.execute(trx)
        ).rows[0]?.transaction_read_only
      }))
      expect(level).toEqual({ isolation: 'repeatable read', readOnly: 'on' })
    }
  )
})
