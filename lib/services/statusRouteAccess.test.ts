import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'

import { canActorReadStatus, isStatusPubliclyReadable } from './statusAccess'
import { filterReadableStatuses } from './statusRouteAccess'

vi.mock('./statusAccess', () => ({
  canActorReadStatus: vi.fn(),
  isStatusPubliclyReadable: vi.fn()
}))

const createStatus = (id: string) =>
  ({
    id,
    actorId: 'https://example.com/users/alice'
  }) as Status

describe('filterReadableStatuses', () => {
  const getAcceptedFollowTargetActorIds = vi.fn()
  const database = { getAcceptedFollowTargetActorIds } as unknown as Database
  const currentActor = {
    id: 'https://example.com/users/bob'
  } as Actor

  beforeEach(() => {
    vi.clearAllMocks()
    getAcceptedFollowTargetActorIds.mockResolvedValue([
      'https://example.com/users/alice'
    ])
    ;(isStatusPubliclyReadable as jest.Mock).mockReturnValue(false)
    ;(canActorReadStatus as jest.Mock).mockResolvedValue(false)
  })

  it('does not run asynchronous access checks for public statuses', async () => {
    const publicStatus = createStatus('public')
    const privateStatus = createStatus('private')
    ;(isStatusPubliclyReadable as jest.Mock).mockImplementation(
      (status: Status) => status.id === publicStatus.id
    )
    ;(canActorReadStatus as jest.Mock).mockResolvedValue(true)

    const statuses = await filterReadableStatuses({
      database,
      statuses: [publicStatus, privateStatus],
      currentActor
    })

    expect(statuses).toEqual([publicStatus, privateStatus])
    expect(getAcceptedFollowTargetActorIds).toHaveBeenCalledWith({
      actorId: currentActor.id,
      targetActorIds: [privateStatus.actorId]
    })
    expect(canActorReadStatus).toHaveBeenCalledTimes(1)
    expect(canActorReadStatus).toHaveBeenCalledWith({
      database,
      status: privateStatus,
      currentActor,
      followerStateByActorId: new Map([[privateStatus.actorId, true]]),
      // One map for the batch, so each hosted Bluesky author is checked once.
      hostedBlueskyMemo: new Map()
    })
  })

  it('returns only public statuses for anonymous readers', async () => {
    const publicStatus = createStatus('public')
    const privateStatus = createStatus('private')
    ;(isStatusPubliclyReadable as jest.Mock).mockImplementation(
      (status: Status) => status.id === publicStatus.id
    )

    const statuses = await filterReadableStatuses({
      database,
      statuses: [publicStatus, privateStatus],
      currentActor: null
    })

    expect(statuses).toEqual([publicStatus])
    expect(getAcceptedFollowTargetActorIds).not.toHaveBeenCalled()
    expect(canActorReadStatus).not.toHaveBeenCalled()
  })

  it("asks canActorReadStatus about a hosted account's Bluesky post for an anonymous reader", async () => {
    const hosted = { ...createStatus('hosted'), blueskyHosted: true } as Status
    const remote = createStatus('remote')
    ;(canActorReadStatus as jest.Mock).mockImplementation(
      async ({ status }: { status: Status }) => status.id === hosted.id
    )

    const statuses = await filterReadableStatuses({
      database,
      statuses: [remote, hosted],
      currentActor: null
    })

    expect(statuses).toEqual([hosted])
    expect(canActorReadStatus).toHaveBeenCalledTimes(1)
    expect(canActorReadStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: hosted, currentActor: null })
    )
    expect(getAcceptedFollowTargetActorIds).not.toHaveBeenCalled()
  })
})
