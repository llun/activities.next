import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { SYNC_BLUESKY_HOME_JOB_NAME } from '@/lib/jobs/names'
import {
  BLUESKY_HOME_IDLE_MS,
  BLUESKY_HOME_OPENED_WRITE_INTERVAL_MS,
  isBlueskyHomeIdle,
  noteBlueskyHomeOpened
} from '@/lib/services/bluesky/homeOpened'
import { getQueue } from '@/lib/services/queue'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import * as homeOpenedMigration from '@/migrations/20261218140000_add_bluesky_home_opened_at'

vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))

const HOUR = 60 * 60 * 1000

describe('noteBlueskyHomeOpened', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const publish = vi.fn()
  const actorId = `https://${TEST_DOMAIN}/users/opener`
  const unlinkedId = `https://${TEST_DOMAIN}/users/unlinked`

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    for (const username of ['opener', 'unlinked']) {
      await database.createAccount({
        email: `${username}@${TEST_DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: `privateKey-${username}`,
        publicKey: `publicKey-${username}`
      })
    }
    await database.saveBlueskyAccount({
      actorId,
      did: 'did:plc:opener',
      handle: 'opener.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    publish.mockReset()
    publish.mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish, runsInline: false } as never)
  })

  const setOpenedAt = (homeOpenedAt: number | null) =>
    testDb.db
      .updateTable('bluesky_accounts')
      .set({
        homeOpenedAt: homeOpenedAt === null ? null : new Date(homeOpenedAt)
      })
      .where('actorId', '=', actorId)
      .execute()
  const openedAt = async () =>
    (await database.getBlueskyAccount({ actorId }))?.homeOpenedAt

  it('counts linking as opening Home', async () => {
    const account = await database.getBlueskyAccount({ actorId })
    expect(account?.homeOpenedAt).toBeGreaterThan(Date.now() - HOUR)
    expect(isBlueskyHomeIdle(account!)).toBe(false)
  })

  it('writes nothing within an hour of the last time', async () => {
    const now = Date.now()
    await setOpenedAt(now - HOUR / 2)

    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now - HOUR / 2)
    expect(publish).not.toHaveBeenCalled()
  })

  it('writes the time when it is older, with no catch-up while Home still syncs', async () => {
    const now = Date.now()
    await setOpenedAt(now - 2 * BLUESKY_HOME_OPENED_WRITE_INTERVAL_MS)

    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now)
    expect(publish).not.toHaveBeenCalled()
  })

  it('writes an unset time without a catch-up', async () => {
    const now = Date.now()
    await setOpenedAt(null)

    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now)
    expect(publish).not.toHaveBeenCalled()
  })

  it('queues a sync at once when Home had not been opened for a week', async () => {
    const now = Date.now()
    await setOpenedAt(now - BLUESKY_HOME_IDLE_MS - HOUR)
    expect(
      isBlueskyHomeIdle((await database.getBlueskyAccount({ actorId }))!, now)
    ).toBe(true)

    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith({
      id: expect.stringMatching(/^bluesky-home-open:/),
      name: SYNC_BLUESKY_HOME_JOB_NAME,
      data: { actorId }
    })
    expect(
      isBlueskyHomeIdle((await database.getBlueskyAccount({ actorId }))!, now)
    ).toBe(false)

    // Opened again right after: written already, nothing more.
    await noteBlueskyHomeOpened(database, { id: actorId }, now + 1)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('leaves the catch-up to the sweep when the queue runs jobs inline', async () => {
    const now = Date.now()
    await setOpenedAt(now - BLUESKY_HOME_IDLE_MS - HOUR)
    vi.mocked(getQueue).mockReturnValue({ publish, runsInline: true } as never)

    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now)
    expect(publish).not.toHaveBeenCalled()
  })

  it('marks a link the migration filled in as opened again, and catches it up after a week', async () => {
    await homeOpenedMigration.down(testDb.db)
    await homeOpenedMigration.up(testDb.db)
    await homeOpenedMigration.up(testDb.db)
    const migratedAt = await openedAt()
    expect(migratedAt).toBeGreaterThan(Date.now() - HOUR)
    expect(migratedAt).toBeLessThanOrEqual(Date.now())

    const now = migratedAt! + BLUESKY_HOME_IDLE_MS + HOUR
    await noteBlueskyHomeOpened(database, { id: actorId }, now)

    expect(await openedAt()).toBe(now)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('does nothing for an actor with no linked account', async () => {
    await noteBlueskyHomeOpened(database, { id: unlinkedId })

    expect(publish).not.toHaveBeenCalled()
  })

  it('never throws when the queue cannot take the job', async () => {
    const now = Date.now()
    await setOpenedAt(now - BLUESKY_HOME_IDLE_MS - HOUR)
    publish.mockRejectedValueOnce(new Error('queue down'))

    await expect(
      noteBlueskyHomeOpened(database, { id: actorId }, now)
    ).resolves.toBeUndefined()
  })
})
