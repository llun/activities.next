import bcrypt from 'bcrypt'

import { MAX_PDS_SESSIONS_PER_APP_PASSWORD } from '@/lib/database/domains/pds/queries'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  BCRYPT_COST,
  comparePassword,
  hashPassword
} from '@/lib/services/auth/passwordHash'

import {
  DUMMY_PASSWORD_HASH,
  MAX_APP_PASSWORDS_PER_DID,
  createAppPassword,
  generateAppPassword,
  listAppPasswords,
  normalizeAppPassword,
  revokeAppPassword,
  verifyAppPassword
} from './appPasswords'
import {
  PdsAppPasswordLimitError,
  PdsAppPasswordNameTakenError,
  PdsValidationError
} from './errors'

// Real bcrypt, at the lowest cost so the suite stays fast; compares are watched.
vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4),
    comparePassword: vi.fn(actual.comparePassword)
  }
})

const DID = 'did:plc:apppasswordsalice'
const OTHER_DID = 'did:plc:apppasswordsbob'

describe('PDS app passwords', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  beforeEach(() => {
    vi.mocked(comparePassword).mockClear()
  })

  it('generates 16 base32 characters in groups of four', () => {
    const seen = new Set<string>()
    for (let index = 0; index < 50; index += 1) {
      const password = generateAppPassword()
      expect(password).toMatch(
        /^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/
      )
      seen.add(password)
    }
    expect(seen.size).toBe(50)
  })

  it('normalizes case, dashes and whitespace and rejects anything else', () => {
    expect(normalizeAppPassword('ABCD-efgh-2345-67AB')).toBe('abcdefgh234567ab')
    expect(normalizeAppPassword(' abcd efgh\t2345 67ab ')).toBe(
      'abcdefgh234567ab'
    )
    expect(normalizeAppPassword('abcd-efgh-2345-67a')).toBeNull()
    expect(normalizeAppPassword('abcd-efgh-2345-67ab1')).toBeNull()
    expect(normalizeAppPassword('abcd-efgh-2345-67a0')).toBeNull()
    expect(normalizeAppPassword('')).toBeNull()
  })

  it('creates a password returned once and finds its row from any spelling', async () => {
    const created = await createAppPassword({
      database,
      did: DID,
      name: '  Phone  ',
      privileged: true
    })
    expect(created).toMatchObject({ name: 'Phone', privileged: true })
    await createAppPassword({
      database,
      did: DID,
      name: 'Tablet',
      privileged: false
    })

    const listed = await listAppPasswords({ database, did: DID })
    expect(listed.map((row) => row.name)).toEqual(['Phone', 'Tablet'])
    expect(JSON.stringify(listed)).not.toContain('Hash')

    const spelled = ` ${created.password.toUpperCase().replace(/-/g, ' ')} `
    const row = await verifyAppPassword({
      database,
      did: DID,
      password: spelled
    })
    expect(row).toMatchObject({ name: 'Phone', privileged: true })
    expect(row?.passwordHash).not.toContain(created.password)
    // Only the first 4 characters are stored in the clear; no keyed hash.
    expect(row?.prefix).toBe(created.password.slice(0, 4))
    expect(Object.keys(row!).sort()).toEqual(
      [
        'createdAt',
        'did',
        'id',
        'lastUsedAt',
        'name',
        'passwordHash',
        'prefix',
        'privileged'
      ].sort()
    )
    expect(comparePassword).toHaveBeenCalledTimes(1)
  })

  it('returns null for a wrong password or another DID, comparing once with the dummy hash, and skips bcrypt for malformed input', async () => {
    const created = await createAppPassword({
      database,
      did: DID,
      name: 'Laptop',
      privileged: false
    })
    const dummyHash = async () => {
      expect(comparePassword).toHaveBeenCalledTimes(1)
      const [, hash] = vi.mocked(comparePassword).mock.calls[0]
      vi.mocked(comparePassword).mockClear()
      return hash
    }

    // A password whose prefix no row has: one compare, against the dummy.
    const otherPrefix = created.password.startsWith('aaaa') ? 'bbbb' : 'aaaa'
    await expect(
      verifyAppPassword({
        database,
        did: DID,
        password: `${otherPrefix}${generateAppPassword().slice(4)}`
      })
    ).resolves.toBeNull()
    const missHash = await dummyHash()

    await expect(
      verifyAppPassword({
        database,
        did: OTHER_DID,
        password: created.password
      })
    ).resolves.toBeNull()
    expect(await dummyHash()).toBe(missHash)

    expect(missHash).toMatch(/^\$2b\$10\$/)

    // Same prefix, wrong rest: one compare, against that row's own hash.
    await expect(
      verifyAppPassword({
        database,
        did: DID,
        password: `${created.password.slice(0, 4)}${otherPrefix}${created.password.slice(9)}`
      })
    ).resolves.toBeNull()
    expect(await dummyHash()).not.toBe(missHash)

    // Input that is not an app password's shape costs no bcrypt at all.
    await expect(
      verifyAppPassword({ database, did: DID, password: 'not a password' })
    ).resolves.toBeNull()
    expect(comparePassword).not.toHaveBeenCalled()
  })

  it('uses a dummy hash of the same bcrypt cost as stored passwords, so a miss takes as long as a wrong password', () => {
    expect(bcrypt.getRounds(DUMMY_PASSWORD_HASH)).toBe(BCRYPT_COST)
  })

  it('finds the right row when two of an account’s passwords share a prefix', async () => {
    const did = 'did:plc:apppasswordssharedprefix'
    const first = await createAppPassword({
      database,
      did,
      name: 'First',
      privileged: false
    })
    const second = await createAppPassword({
      database,
      did,
      name: 'Second',
      privileged: true
    })
    // Give both the same stored prefix, as a 1-in-a-million collision would.
    await testDb.db
      .updateTable('pds_app_passwords')
      .set({ prefix: first.password.slice(0, 4) })
      .where('did', '=', did)
      .execute()
    const secondWithFirstPrefix = `${first.password.slice(0, 4)}${second.password.slice(4)}`
    // The second row's hash is of its own full password, so rewrite it too.
    await testDb.db
      .updateTable('pds_app_passwords')
      .set({
        passwordHash: await hashPassword(
          secondWithFirstPrefix.replace(/-/g, '')
        )
      })
      .where('did', '=', did)
      .where('name', '=', 'Second')
      .execute()

    await expect(
      verifyAppPassword({ database, did, password: secondWithFirstPrefix })
    ).resolves.toMatchObject({ name: 'Second', privileged: true })
    await expect(
      verifyAppPassword({ database, did, password: first.password })
    ).resolves.toMatchObject({ name: 'First' })
  })

  it('refuses a duplicate name, a bad name and more than the cap per DID', async () => {
    await expect(
      createAppPassword({
        database,
        did: DID,
        name: 'Phone',
        privileged: false
      })
    ).rejects.toBeInstanceOf(PdsAppPasswordNameTakenError)
    await expect(
      createAppPassword({ database, did: DID, name: '   ', privileged: false })
    ).rejects.toBeInstanceOf(PdsValidationError)
    await expect(
      createAppPassword({
        database,
        did: DID,
        name: 'x'.repeat(65),
        privileged: false
      })
    ).rejects.toBeInstanceOf(PdsValidationError)

    const did = 'did:plc:apppasswordscap'
    for (let index = 0; index < MAX_APP_PASSWORDS_PER_DID; index += 1) {
      await createAppPassword({
        database,
        did,
        name: `app ${index}`,
        privileged: false
      })
    }
    await expect(
      createAppPassword({ database, did, name: 'one more', privileged: false })
    ).rejects.toBeInstanceOf(PdsAppPasswordLimitError)
    // The cap is per DID.
    await expect(
      createAppPassword({
        database,
        did: OTHER_DID,
        name: 'one more',
        privileged: false
      })
    ).resolves.toMatchObject({ name: 'one more' })
  })

  it('revokes a password and only the sessions it signed in', async () => {
    const did = 'did:plc:apppasswordsrevoke'
    const keep = await createAppPassword({
      database,
      did,
      name: 'Keep',
      privileged: false
    })
    const revoke = await createAppPassword({
      database,
      did,
      name: 'Revoke',
      privileged: false
    })
    const keepRow = await verifyAppPassword({
      database,
      did,
      password: keep.password
    })
    const revokeRow = await verifyAppPassword({
      database,
      did,
      password: revoke.password
    })
    const expiresAt = Date.now() + 60_000
    await database.createPdsSession({
      id: 'revoke-session-keep',
      did,
      appPasswordId: keepRow!.id,
      currentRefreshJti: 'revoke-jti-keep',
      expiresAt
    })
    await database.createPdsSession({
      id: 'revoke-session-gone',
      did,
      appPasswordId: revokeRow!.id,
      currentRefreshJti: 'revoke-jti-gone',
      expiresAt
    })

    await expect(
      revokeAppPassword({ database, did, name: 'Revoke' })
    ).resolves.toBe(true)
    await expect(
      revokeAppPassword({ database, did, name: 'Revoke' })
    ).resolves.toBe(false)

    expect(
      await database.getPdsSession({ id: 'revoke-session-gone' })
    ).toBeNull()
    expect(
      await database.getPdsSession({ id: 'revoke-session-keep' })
    ).not.toBeNull()
    await expect(
      verifyAppPassword({ database, did, password: revoke.password })
    ).resolves.toBeNull()
  })

  it('keeps at most 100 sessions per app password, dropping the oldest', async () => {
    const did = 'did:plc:apppasswordssessioncap'
    const other = 'other-app-password'
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const start = Date.now()
      const create = (index: number, appPasswordId = 'cap-app-password') => {
        vi.setSystemTime(start + index * 1000)
        return database.createPdsSession({
          id: `cap-session-${appPasswordId}-${index}`,
          did,
          appPasswordId,
          currentRefreshJti: `cap-jti-${appPasswordId}-${index}`,
          expiresAt: start + 60 * 60 * 1000
        })
      }
      await create(0, other)
      for (
        let index = 0;
        index < MAX_PDS_SESSIONS_PER_APP_PASSWORD;
        index += 1
      ) {
        await create(index)
      }
      expect(
        await database.getPdsSession({ id: 'cap-session-cap-app-password-0' })
      ).not.toBeNull()

      await create(MAX_PDS_SESSIONS_PER_APP_PASSWORD)
      expect(
        await database.getPdsSession({ id: 'cap-session-cap-app-password-0' })
      ).toBeNull()
      for (const index of [1, MAX_PDS_SESSIONS_PER_APP_PASSWORD]) {
        expect(
          await database.getPdsSession({
            id: `cap-session-cap-app-password-${index}`
          })
        ).not.toBeNull()
      }
      // Another app password's sessions are not counted or touched.
      expect(
        await database.getPdsSession({ id: `cap-session-${other}-0` })
      ).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
