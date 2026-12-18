import type { Database } from '@/lib/database/types'
import { SYNC_BLUESKY_HOME_JOB_NAME } from '@/lib/jobs/names'
import { syncBlueskyHomeJob } from '@/lib/jobs/syncBlueskyHomeJob'
import { syncBlueskyHome } from '@/lib/services/bluesky/sync'

vi.mock('@/lib/services/bluesky/sync', () => ({ syncBlueskyHome: vi.fn() }))

const actor = {
  id: 'https://social.example/users/a',
  account: { approvedAt: 1 }
}

const run = (database: unknown, data: unknown = { actorId: actor.id }) =>
  syncBlueskyHomeJob(database as Database, {
    id: 'job',
    name: SYNC_BLUESKY_HOME_JOB_NAME,
    data: data as Record<string, unknown>
  })

describe('syncBlueskyHomeJob', () => {
  beforeEach(() => {
    vi.mocked(syncBlueskyHome).mockReset()
  })

  it('syncs the Home of an actor with a linked account', async () => {
    const database = {
      getActorFromId: vi.fn().mockResolvedValue(actor),
      getBlueskyAccount: vi.fn().mockResolvedValue({ actorId: actor.id })
    }
    await run(database)
    expect(database.getActorFromId).toHaveBeenCalledWith({ id: actor.id })
    expect(syncBlueskyHome).toHaveBeenCalledWith(database, actor, {
      home: true
    })
  })

  it('leaves the Home timeline out once Home has not been opened for a week', async () => {
    const opened = (daysAgo: number) => ({
      actorId: actor.id,
      homeOpenedAt: Date.now() - daysAgo * 24 * 60 * 60 * 1000
    })
    const database = {
      getActorFromId: vi.fn().mockResolvedValue(actor),
      getBlueskyAccount: vi
        .fn()
        .mockResolvedValueOnce(opened(8))
        .mockResolvedValueOnce(opened(6))
    }
    await run(database)
    await run(database)
    expect(
      vi.mocked(syncBlueskyHome).mock.calls.map((call) => call[2])
    ).toEqual([{ home: false }, { home: true }])
  })

  it('skips an actor that unlinked since the job was published', async () => {
    await run({
      getActorFromId: vi.fn().mockResolvedValue(actor),
      getBlueskyAccount: vi.fn().mockResolvedValue(null)
    })
    expect(syncBlueskyHome).not.toHaveBeenCalled()
  })

  it.each([
    ['suspended', { suspendedAt: 1 }],
    ['being deleted', { deletionStatus: 'scheduled' }],
    ['disabled', { account: { disabledAt: 1 } }],
    [
      'unconfirmed',
      {
        account: {
          approvedAt: 1,
          verificationCode: 'code',
          emailVerified: false
        }
      }
    ],
    ['unapproved', { account: { approvedAt: null } }]
  ])('skips an actor that is %s', async (_, state) => {
    await run({
      getActorFromId: vi.fn().mockResolvedValue({ ...actor, ...state }),
      getBlueskyAccount: vi.fn().mockResolvedValue({ actorId: actor.id })
    })
    expect(syncBlueskyHome).not.toHaveBeenCalled()
  })

  // A hosted account: its repo's effective status decides, read by DID, so a
  // suspended merged Bluesky owner (or one turned off) gets no sync.
  it.each([
    ['active', { suspendedAt: null, account: { approvedAt: 1 } }, true],
    ['owner suspended', { suspendedAt: 2, account: { approvedAt: 1 } }, false],
    ['owner unreadable', null, false]
  ])('for a hosted account whose repo is %s', async (_, statusActor, syncs) => {
    const database = {
      getActorFromId: vi.fn().mockResolvedValue(actor),
      getBlueskyAccount: vi.fn().mockResolvedValue({
        actorId: 'https://bsky.app/profile/did:plc:hosted',
        did: 'did:plc:hosted',
        authType: 'hosted'
      }),
      getPdsRepo: vi
        .fn()
        .mockResolvedValue({ did: 'did:plc:hosted', status: 'active' }),
      getPdsRepoStatusActor: vi.fn().mockResolvedValue(statusActor)
    }
    await run(database)
    expect(database.getPdsRepoStatusActor).toHaveBeenCalledWith({
      did: 'did:plc:hosted'
    })
    expect(vi.mocked(syncBlueskyHome).mock.calls.length).toBe(syncs ? 1 : 0)
  })

  it('skips an actor that is gone, and malformed data', async () => {
    const database = {
      getActorFromId: vi.fn().mockResolvedValue(null),
      getBlueskyAccount: vi.fn()
    }
    await run(database)
    await run(database, { nope: true })
    expect(syncBlueskyHome).not.toHaveBeenCalled()
  })
})
