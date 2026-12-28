import { DELETE_UNUSED_UPLOAD_JOB_NAME } from '@/lib/jobs/names'
import { logger } from '@/lib/utils/logger'

import { watchPresignedUpload } from './unusedUploads'

const queue = vi.hoisted(() => ({
  publish: vi.fn(),
  dropsDelayedJobs: false
}))
vi.mock('@/lib/services/queue', () => ({ getQueue: () => queue }))

describe('watchPresignedUpload', () => {
  const data = { storage: 'media', id: '1', path: 'medias/a.png' } as const

  beforeEach(() => {
    queue.publish.mockReset()
    queue.dropsDelayedJobs = false
  })

  it('looks at the upload an hour after its URL expired', async () => {
    await watchPresignedUpload(data, 600)
    expect(queue.publish).toHaveBeenCalledExactlyOnceWith({
      id: expect.any(String),
      name: DELETE_UNUSED_UPLOAD_JOB_NAME,
      data: { ...data, isLast: false },
      delaySeconds: 4200
    })
  })

  // It would run at once, while the upload is still being sent.
  it('leaves it on a queue that cannot wait', async () => {
    queue.dropsDelayedJobs = true
    await watchPresignedUpload(data, 600)
    expect(queue.publish).not.toHaveBeenCalled()
  })

  it('does not fail the upload when the queue is down', async () => {
    const error = new Error('down')
    queue.publish.mockRejectedValue(error)
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {})
    await expect(watchPresignedUpload(data, 600)).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ err: error }))
    log.mockRestore()
  })
})
