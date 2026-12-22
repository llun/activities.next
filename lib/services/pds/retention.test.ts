import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'

import { pruneExpiredPdsSpaceSharing } from './retention'

const HOUR = 60 * 60 * 1000
const NOW = new Date('2026-12-22T12:00:00Z').getTime()

describe('pruneExpiredPdsSpaceSharing', () => {
  const { database, db, prepare, destroy } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const at = (offset: number) => new Date(NOW + offset)

  it('deletes expired revocations and the registrations nothing is owed to', async () => {
    await db
      .insertInto('pds_space_revoked_credentials')
      .values([
        { credentialKey: 'expired'.padEnd(43, '-'), expiresAt: at(-1000) },
        { credentialKey: 'current'.padEnd(43, '-'), expiresAt: at(1000) }
      ])
      .execute()
    const registrations: [
      token: string,
      expiresAt: Date,
      pendingNotice?: string,
      noticeUntil?: Date
    ][] = [
      ['active', at(HOUR)],
      ['lapsed-recently', at(-71 * HOUR)],
      ['lapsed-long-ago', at(-73 * HOUR)],
      // A pending notice keeps the row until its own deadline.
      ['notice-owed', at(-100 * HOUR), 'registrationExpired', at(HOUR)],
      ['notice-closed', at(HOUR), 'spaceDeleted', at(-1000)]
    ]
    for (const [
      token,
      expiresAt,
      pendingNotice = null,
      noticeUntil = null
    ] of registrations) {
      await db
        .insertInto('pds_space_notify_registrations')
        .values({
          spaceId: 1,
          registrationKey: token.padEnd(43, '-'),
          endpoint: 'https://sync.example',
          token,
          expiresAt,
          pendingNotice,
          noticeUntil
        })
        .execute()
    }

    // One revocation and two registrations.
    expect(await pruneExpiredPdsSpaceSharing(database, { now: NOW })).toBe(3)

    const credentials = await db
      .selectFrom('pds_space_revoked_credentials')
      .select('credentialKey')
      .execute()
    expect(credentials.map((row) => row.credentialKey)).toEqual([
      'current'.padEnd(43, '-')
    ])
    const kept = await db
      .selectFrom('pds_space_notify_registrations')
      .select('token')
      .orderBy('token', 'asc')
      .execute()
    expect(kept.map((row) => row.token)).toEqual([
      'active',
      'lapsed-recently',
      'notice-owed'
    ])

    expect(await pruneExpiredPdsSpaceSharing(database, { now: NOW })).toBe(0)
  })
})
