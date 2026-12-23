import { getPdsConfig } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { sweepExpiredAccountArchives } from '@/lib/services/accountArchive/expiry'
import { sweepStuckAccountArchives } from '@/lib/services/accountArchive/reaper'
import { sweepStuckAccountImports } from '@/lib/services/accountImport/reaper'
import { runActorDeletionSweepSteps } from '@/lib/services/actors/actorDeletion'
import { sweepLapsedPlans } from '@/lib/services/billing/lapse'
import { sweepBlueskyPostEdits } from '@/lib/services/bluesky/postEdit'
import { pruneOldBlueskyPosts } from '@/lib/services/bluesky/prune'
import { sweepBlueskyReplyWrites } from '@/lib/services/bluesky/replyWrite'
import { getQueue } from '@/lib/services/queue'
import { purgeExpiredQueueJobs } from '@/lib/services/queue/retention'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/config/blueskyPds', () => ({ getPdsConfig: vi.fn() }))
vi.mock('@/lib/services/accountArchive/expiry', () => ({
  sweepExpiredAccountArchives: vi.fn()
}))
vi.mock('@/lib/services/accountArchive/reaper', () => ({
  sweepStuckAccountArchives: vi.fn()
}))
vi.mock('@/lib/services/accountImport/reaper', () => ({
  sweepStuckAccountImports: vi.fn()
}))
vi.mock('@/lib/services/billing/lapse', () => ({ sweepLapsedPlans: vi.fn() }))
vi.mock('@/lib/services/bluesky/prune', () => ({
  pruneOldBlueskyPosts: vi.fn()
}))
vi.mock('@/lib/services/bluesky/postEdit', () => ({
  sweepBlueskyPostEdits: vi.fn()
}))
vi.mock('@/lib/services/bluesky/replyWrite', () => ({
  sweepBlueskyReplyWrites: vi.fn()
}))
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))
vi.mock('@/lib/services/queue/retention', () => ({
  purgeExpiredQueueJobs: vi.fn()
}))
vi.mock('@/lib/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

const database = {
  getActorsScheduledForDeletion: vi.fn().mockResolvedValue([]),
  deleteExpiredIdempotencyKeys: vi.fn().mockResolvedValue(0),
  deleteExpiredRemoteSignatureSchemes: vi.fn().mockResolvedValue(0)
} as unknown as Database

describe('runActorDeletionSweepSteps', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getPdsConfig).mockReturnValue(null)
    vi.mocked(getQueue).mockReturnValue({
      runsInline: false,
      publish: vi.fn()
    } as unknown as ReturnType<typeof getQueue>)
    vi.mocked(sweepExpiredAccountArchives).mockResolvedValue(0)
    vi.mocked(sweepStuckAccountArchives).mockResolvedValue(0)
    vi.mocked(sweepStuckAccountImports).mockResolvedValue(0)
    vi.mocked(purgeExpiredQueueJobs).mockResolvedValue(undefined)
    vi.mocked(sweepBlueskyReplyWrites).mockResolvedValue(undefined)
    vi.mocked(sweepBlueskyPostEdits).mockResolvedValue(undefined)
    vi.mocked(pruneOldBlueskyPosts).mockResolvedValue(0)
  })

  it('runs the Bluesky reply write sweep on every pass', async () => {
    await runActorDeletionSweepSteps(database)

    expect(sweepBlueskyReplyWrites).toHaveBeenCalledWith(database)
  })

  it('runs the lapsed plan sweep on every pass, and goes on when it fails', async () => {
    vi.mocked(sweepLapsedPlans).mockRejectedValueOnce(new Error('down'))
    await runActorDeletionSweepSteps(database)

    expect(sweepLapsedPlans).toHaveBeenCalledWith(database)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Lapsed plan sweep failed' })
    )
    expect(purgeExpiredQueueJobs).toHaveBeenCalled()
  })

  it('runs the Bluesky post edit sweep on every pass', async () => {
    await runActorDeletionSweepSteps(database)

    expect(sweepBlueskyPostEdits).toHaveBeenCalledWith(database)
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('prunes space credential revocations and registrations while the PDS is on', async () => {
    vi.mocked(getPdsConfig).mockReturnValue(
      {} as ReturnType<typeof getPdsConfig>
    )
    const deleteCredentials = vi.fn().mockResolvedValue(1)
    const deleteRegistrations = vi.fn().mockResolvedValue(1)
    await runActorDeletionSweepSteps({
      ...database,
      deleteExpiredPdsSpaceRevokedCredentials: deleteCredentials,
      deleteExpiredPdsSpaceNotifyRegistrations: deleteRegistrations
    } as unknown as Database)

    expect(deleteCredentials).toHaveBeenCalledTimes(1)
    expect(deleteRegistrations).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledWith({
      message:
        'Pruned expired PDS space credential revocations and registrations',
      count: 2
    })
  })

  it('prunes empty copies of spaces while the PDS is on', async () => {
    vi.mocked(getPdsConfig).mockReturnValue(
      {} as ReturnType<typeof getPdsConfig>
    )
    const listCopies = vi.fn().mockResolvedValue([])
    await runActorDeletionSweepSteps({
      ...database,
      listEmptyPdsSpaceCopies: listCopies
    } as unknown as Database)
    expect(listCopies).toHaveBeenCalledTimes(1)
  })

  it('looks for space notices that were never queued while the PDS is on', async () => {
    vi.mocked(getPdsConfig).mockReturnValue(
      {} as ReturnType<typeof getPdsConfig>
    )
    const listNotices = vi.fn().mockResolvedValue([])
    await runActorDeletionSweepSteps({
      ...database,
      listUntriedPdsSpaceNotices: listNotices
    } as unknown as Database)
    expect(listNotices).toHaveBeenCalledTimes(1)
  })

  it('prunes old unused Bluesky posts on every pass, last', async () => {
    await runActorDeletionSweepSteps(database)

    expect(pruneOldBlueskyPosts).toHaveBeenCalledWith(database)
    expect(
      vi.mocked(pruneOldBlueskyPosts).mock.invocationCallOrder[0]
    ).toBeGreaterThan(
      vi.mocked(purgeExpiredQueueJobs).mock.invocationCallOrder[0]
    )
  })

  it('runs the queue retention on every pass', async () => {
    await runActorDeletionSweepSteps(database)

    expect(purgeExpiredQueueJobs).toHaveBeenCalledWith(database)
  })

  it('still runs the later steps when one step fails', async () => {
    vi.mocked(sweepStuckAccountImports).mockRejectedValue(new Error('boom'))
    vi.mocked(sweepBlueskyReplyWrites).mockRejectedValue(new Error('down'))
    vi.mocked(sweepBlueskyPostEdits).mockRejectedValue(new Error('gone'))
    vi.mocked(pruneOldBlueskyPosts).mockRejectedValue(new Error('slow'))
    vi.mocked(purgeExpiredQueueJobs).mockRejectedValue(new Error('config'))

    await runActorDeletionSweepSteps(database)

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Stuck account import sweep failed' })
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Bluesky reply write sweep failed' })
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Bluesky post edit sweep failed' })
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Old Bluesky post prune failed' })
    )
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Queue retention sweep failed' })
    )
    expect(pruneOldBlueskyPosts).toHaveBeenCalledWith(database)
    expect(purgeExpiredQueueJobs).toHaveBeenCalledWith(database)
  })
})
