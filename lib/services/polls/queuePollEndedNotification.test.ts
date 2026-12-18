import { NOTIFY_POLL_ENDED_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'

import { queuePollEndedNotification } from './queuePollEndedNotification'

const publish = vi.fn()
vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn(() => ({ publish }))
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { error: vi.fn() }
}))

const now = new Date('2026-12-01T10:00:00.000Z').getTime()

describe('queuePollEndedNotification', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    publish.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('queues the job for one second after the deadline, one job per deadline', async () => {
    const status = {
      id: 'https://llun.test/statuses/poll',
      endAt: now + 90_000
    }
    await queuePollEndedNotification(status)
    expect(publish).toHaveBeenCalledWith({
      id: getHashFromString(`${status.id}#poll-ended/${status.endAt}`),
      name: NOTIFY_POLL_ENDED_JOB_NAME,
      data: { statusId: status.id, endAt: status.endAt },
      delaySeconds: 91
    })
  })

  it('runs a poll that already ended right away', async () => {
    await queuePollEndedNotification({ id: 'poll', endAt: now - 5000 })
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ delaySeconds: 1 })
    )
  })

  it('never fails the caller when the queue is down', async () => {
    vi.mocked(getQueue).mockReturnValueOnce({
      publish: vi.fn().mockRejectedValue(new Error('down'))
    } as unknown as ReturnType<typeof getQueue>)
    await expect(
      queuePollEndedNotification({ id: 'poll', endAt: now })
    ).resolves.toBeUndefined()
  })
})
