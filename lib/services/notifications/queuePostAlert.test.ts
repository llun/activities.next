import { NOTIFY_POST_ALERT_JOB_NAME } from '@/lib/jobs/names'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

import { queuePostAlert } from './queuePostAlert'

const publish = vi.fn()
vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn(() => ({ publish }))
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { error: vi.fn() }
}))

const AUTHOR = 'https://llun.test/users/author'
const status = {
  id: `${AUTHOR}/statuses/1`,
  actorId: AUTHOR,
  type: 'Note' as const
}

const databaseWith = (followerIds: string[]) =>
  ({
    getPostAlertFollowerIds: vi.fn().mockResolvedValue(followerIds)
  }) as unknown as Parameters<typeof queuePostAlert>[0]['database']

describe('queuePostAlert', () => {
  beforeEach(() => {
    publish.mockReset()
    vi.mocked(logger.error).mockClear()
  })

  it('queues one job per post when another account wants alerts', async () => {
    await queuePostAlert({
      database: databaseWith(['https://llun.test/users/reader']),
      status
    })
    expect(publish).toHaveBeenCalledWith({
      id: getHashFromString(`${status.id}#post-alert`),
      name: NOTIFY_POST_ALERT_JOB_NAME,
      data: { statusId: status.id }
    })
  })

  it('queues nothing when no one but the author wants alerts', async () => {
    await queuePostAlert({ database: databaseWith([]), status })
    await queuePostAlert({ database: databaseWith([AUTHOR]), status })
    expect(publish).not.toHaveBeenCalled()
  })

  it('queues nothing for a repost', async () => {
    await queuePostAlert({
      database: databaseWith(['https://llun.test/users/reader']),
      status: { ...status, type: 'Announce' }
    })
    expect(publish).not.toHaveBeenCalled()
  })

  it('logs and never throws when the queue fails', async () => {
    publish.mockRejectedValueOnce(new Error('queue down'))
    await expect(
      queuePostAlert({
        database: databaseWith(['https://llun.test/users/reader']),
        status
      })
    ).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.anything() })
    )
  })
})
