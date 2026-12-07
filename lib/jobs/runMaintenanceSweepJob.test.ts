import type { Database } from '@/lib/database/types'
import { RUN_MAINTENANCE_SWEEP_JOB_NAME } from '@/lib/jobs/names'
import { runMaintenanceSweepJob } from '@/lib/jobs/runMaintenanceSweepJob'
import { runActorDeletionSweepSteps } from '@/lib/services/actors/actorDeletion'
import { publishBlueskyHomeSyncs } from '@/lib/services/bluesky/syncSweep'

vi.mock('@/lib/services/actors/actorDeletion', () => ({
  runActorDeletionSweepSteps: vi.fn()
}))
vi.mock('@/lib/services/bluesky/syncSweep', () => ({
  publishBlueskyHomeSyncs: vi.fn()
}))

describe('runMaintenanceSweepJob', () => {
  const database = { id: 'database' } as unknown as Database
  const message = {
    id: 'maintenance',
    name: RUN_MAINTENANCE_SWEEP_JOB_NAME,
    data: {}
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('runs every periodic sweep once', async () => {
    await runMaintenanceSweepJob(database, message)

    expect(runActorDeletionSweepSteps).toHaveBeenCalledWith(database)
    expect(publishBlueskyHomeSyncs).toHaveBeenCalledWith(database)
  })

  // The next scheduled run is the retry, so a failing step never fails the job.
  it('does not fail when the Bluesky sync publish throws', async () => {
    vi.mocked(publishBlueskyHomeSyncs).mockRejectedValue(new Error('down'))

    await expect(
      runMaintenanceSweepJob(database, message)
    ).resolves.toBeUndefined()
  })
})
