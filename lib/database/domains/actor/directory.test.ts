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
  })
})
