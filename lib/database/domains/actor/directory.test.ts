import { getDialectName } from '@/lib/database/kysely/dialect'
import { isActorDiscoverable } from '@/lib/database/kysely/visibility/discoverable'
import {
  databaseBeforeAll,
  getTestDatabaseTable,
  getTestDatabaseWithInstance
} from '@/lib/database/testUtils'
import { Database } from '@/lib/database/types'
import { TEST_DOMAIN } from '@/lib/stub/const'

const withFreshDatabase = async (
  test: (
    database: Database,
    db: ReturnType<typeof getTestDatabaseWithInstance>['db']
  ) => Promise<void>
) => {
  // Isolated: the suite-level database stays open beside this one.
  const instance = getTestDatabaseWithInstance(true)
  const { database, prepare } = instance
  await prepare()
  await database.migrate()
  try {
    await test(database, instance.db)
  } finally {
    await database.destroy()
  }
}

describe('directory', () => {
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  const createLocalAccount = (database: Database, username: string) =>
    database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: 'hash',
      domain: TEST_DOMAIN,
      privateKey: `privateKey-${username}`,
      publicKey: `publicKey-${username}`
    })

  describe('getLocalMastodonActors', () => {
    it('honors limit and offset', async () => {
      await withFreshDatabase(async (database) => {
        await createLocalAccount(database, 'alice')
        await createLocalAccount(database, 'bob')
        await createLocalAccount(database, 'carol')

        const firstPage = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          limit: 2,
          offset: 0
        })
        expect(firstPage).toHaveLength(2)

        const secondPage = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          limit: 2,
          offset: 2
        })
        expect(secondPage).toHaveLength(1)
      })
    })

    it('leaves out accounts that cannot act and profiles being deleted', async () => {
      await withFreshDatabase(async (database, db) => {
        const ids: Record<string, string> = {}
        for (const name of [
          'ready',
          'disabled',
          'pending',
          'unconfirmed',
          'confirmed',
          'deleting'
        ]) {
          ids[name] = await createLocalAccount(database, name)
        }
        const updateAccount = (
          name: string,
          values: {
            disabledAt?: Date
            approvedAt?: null
            verificationCode?: string
            emailVerified?: boolean
          }
        ) =>
          db
            .updateTable('accounts')
            .set(values)
            .where('id', '=', ids[name])
            .execute()
        await updateAccount('disabled', { disabledAt: new Date() })
        await updateAccount('pending', { approvedAt: null })
        await updateAccount('unconfirmed', {
          verificationCode: 'code',
          emailVerified: false
        })
        await updateAccount('confirmed', {
          verificationCode: 'code',
          emailVerified: true
        })
        await db
          .updateTable('actors')
          .set({ deletionStatus: 'scheduled' })
          .where('accountId', '=', ids.deleting)
          .execute()

        const listed = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN
        })
        expect(listed.map((account) => account.username).sort()).toEqual([
          'confirmed',
          'ready'
        ])
      })
    })

    it('hides local and remote accounts with discoverable=false while keeping true, unset, null, and non-false settings', async () => {
      await withFreshDatabase(async (database, db) => {
        const localHidden = await createLocalAccount(database, 'local-hidden')
        const localShown = await createLocalAccount(database, 'local-shown')
        await createLocalAccount(database, 'local-unset')
        const localNull = await createLocalAccount(database, 'local-null')
        const localExplicitNull = await createLocalAccount(
          database,
          'local-explicit-null'
        )

        const setSettingsByAccount = (
          accountId: string,
          settings: string | null
        ) =>
          db
            .updateTable('actors')
            .set({ settings })
            .where('accountId', '=', accountId)
            .execute()

        await setSettingsByAccount(
          localHidden,
          JSON.stringify({ discoverable: false })
        )
        await setSettingsByAccount(
          localShown,
          JSON.stringify({ discoverable: true })
        )
        await setSettingsByAccount(localNull, null)
        await setSettingsByAccount(
          localExplicitNull,
          JSON.stringify({ discoverable: null })
        )

        const insertRemote = (
          username: string,
          settings: string | null,
          suspendedAt: Date | null = null
        ) =>
          db
            .insertInto('actors')
            .values({
              id: `https://remote.test/users/${username}`,
              username,
              domain: 'remote.test',
              publicKey: `pub-${username}`,
              settings,
              suspendedAt
            })
            .execute()

        await insertRemote(
          'remote-hidden',
          JSON.stringify({ discoverable: false })
        )
        await insertRemote(
          'remote-shown',
          JSON.stringify({ discoverable: true })
        )
        await insertRemote('remote-unset', JSON.stringify({}))
        await insertRemote('remote-null', null)

        // Non-boolean / scalar / malformed settings in the table must never
        // make the SQL predicate throw. Marked suspended so Mastodon.Account
        // hydration (which requires boolean discoverable) does not try to
        // serialize them, while we also assert the SQL predicate directly.
        const edgeTimestamp = new Date()
        await insertRemote(
          'edge-str-false',
          JSON.stringify({ discoverable: 'false' }),
          edgeTimestamp
        )
        await insertRemote(
          'edge-zero',
          JSON.stringify({ discoverable: 0 }),
          edgeTimestamp
        )
        await insertRemote('edge-json-null', 'null', edgeTimestamp)
        await insertRemote('edge-json-number', '123', edgeTimestamp)
        await insertRemote('edge-json-string', '"hello"', edgeTimestamp)
        await insertRemote('edge-json-array', '[]', edgeTimestamp)
        if (getDialectName(db) === 'sqlite') {
          await insertRemote('edge-malformed', 'not-json', edgeTimestamp)
        }

        const discoverableRows = await db
          .selectFrom('actors')
          .select('username')
          .where(isActorDiscoverable(db, 'actors'))
          .execute()
        const discoverableUsernames = discoverableRows.map(
          (row) => row.username
        )
        expect(discoverableUsernames).not.toContain('local-hidden')
        expect(discoverableUsernames).not.toContain('remote-hidden')
        expect(discoverableUsernames).toEqual(
          expect.arrayContaining([
            'edge-str-false',
            'edge-zero',
            'edge-json-null',
            'edge-json-number',
            'edge-json-string',
            'edge-json-array',
            ...(getDialectName(db) === 'sqlite' ? ['edge-malformed'] : [])
          ])
        )

        const localOnly = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          local: true
        })
        expect(localOnly.map((account) => account.username).sort()).toEqual([
          'local-explicit-null',
          'local-null',
          'local-shown',
          'local-unset'
        ])

        const allProfiles = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          local: false
        })
        expect(allProfiles.map((account) => account.username).sort()).toEqual([
          'local-explicit-null',
          'local-null',
          'local-shown',
          'local-unset',
          'remote-null',
          'remote-shown',
          'remote-unset'
        ])

        // Admin accounts list must NOT hide discoverable: false accounts.
        const adminAccounts = await database.getAdminAccounts({ local: true })
        expect(adminAccounts.map((record) => record.actor.username)).toContain(
          'local-hidden'
        )
      })
    })

    it('returns a full page when hidden accounts sort ahead of visible ones', async () => {
      await withFreshDatabase(async (database, db) => {
        const names = ['hidden1', 'hidden2', 'vis1', 'vis2', 'vis3'] as const
        const ids: Record<string, string> = {}
        for (const name of names) {
          ids[name] = await createLocalAccount(database, name)
        }
        // Give hidden accounts the newest lastStatusAt and createdAt so they
        // would occupy the first page if filtering happened after LIMIT.
        const base = Date.UTC(2026, 0, 1)
        const timestamps: Record<string, number> = {
          hidden1: base + 50_000,
          hidden2: base + 40_000,
          vis1: base + 30_000,
          vis2: base + 20_000,
          vis3: base + 10_000
        }
        for (const name of names) {
          await db
            .updateTable('actors')
            .set({
              lastStatusAt: new Date(timestamps[name]),
              createdAt: new Date(timestamps[name]),
              ...(name.startsWith('hidden')
                ? { settings: JSON.stringify({ discoverable: false }) }
                : {})
            })
            .where('accountId', '=', ids[name])
            .execute()
        }

        const activePage1 = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          order: 'active',
          limit: 2,
          offset: 0
        })
        expect(activePage1.map((account) => account.username)).toEqual([
          'vis1',
          'vis2'
        ])

        const activePage2 = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          order: 'active',
          limit: 2,
          offset: 2
        })
        expect(activePage2.map((account) => account.username)).toEqual(['vis3'])

        const newPage1 = await database.getLocalMastodonActors({
          localDomain: TEST_DOMAIN,
          order: 'new',
          limit: 2,
          offset: 0
        })
        expect(newPage1.map((account) => account.username)).toEqual([
          'vis1',
          'vis2'
        ])
      })
    })
  })
})
