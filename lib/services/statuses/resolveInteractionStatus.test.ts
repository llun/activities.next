import { Database } from '@/lib/database/types'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { Actor } from '@/lib/types/domain/actor'
import { Status } from '@/lib/types/domain/status'

import { getReadableStatusForAction } from './getReadableStatusForAction'
import { resolveInteractionStatus } from './resolveInteractionStatus'

vi.mock('@/lib/services/statusAccess', () => ({
  canActorReadStatus: vi.fn()
}))

vi.mock('./getReadableStatusForAction', () => ({
  getReadableStatusForAction: vi.fn()
}))

const currentActor = { id: 'https://llun.test/users/viewer' } as Actor
const status = { id: 'https://remote.test/users/someone/statuses/1' } as Status

const makeDatabase = (byUrl: Status | null) =>
  ({
    getStatusFromUrl: vi.fn().mockResolvedValue(byUrl)
  }) as unknown as Database & { getStatusFromUrl: ReturnType<typeof vi.fn> }

describe('resolveInteractionStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('ignores anything that is not a URL', async () => {
    const database = makeDatabase(status)

    await expect(
      resolveInteractionStatus({
        database,
        currentActor,
        uri: 'someone@remote.test'
      })
    ).resolves.toBeNull()
    expect(database.getStatusFromUrl).not.toHaveBeenCalled()
    expect(getReadableStatusForAction).not.toHaveBeenCalled()
  })

  it('returns a stored post found by its permalink when the viewer can read it', async () => {
    const database = makeDatabase(status)
    vi.mocked(canActorReadStatus).mockResolvedValue(true)

    await expect(
      resolveInteractionStatus({
        database,
        currentActor,
        uri: 'https://remote.test/@someone/1'
      })
    ).resolves.toBe(status)
    expect(database.getStatusFromUrl).toHaveBeenCalledWith({
      url: 'https://remote.test/@someone/1',
      currentActorId: currentActor.id
    })
    expect(getReadableStatusForAction).not.toHaveBeenCalled()
  })

  it('hides a stored post the viewer cannot read', async () => {
    const database = makeDatabase(status)
    vi.mocked(canActorReadStatus).mockResolvedValue(false)

    await expect(
      resolveInteractionStatus({
        database,
        currentActor,
        uri: 'https://remote.test/@someone/1'
      })
    ).resolves.toBeNull()
    expect(getReadableStatusForAction).not.toHaveBeenCalled()
  })

  it('falls back to the store-first action lookup by id', async () => {
    const database = makeDatabase(null)
    vi.mocked(getReadableStatusForAction).mockResolvedValue(status)

    await expect(
      resolveInteractionStatus({ database, currentActor, uri: status.id })
    ).resolves.toBe(status)
    expect(getReadableStatusForAction).toHaveBeenCalledWith({
      database,
      statusId: status.id,
      currentActor
    })
  })
})
