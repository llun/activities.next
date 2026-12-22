import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import { logger } from '@/lib/utils/logger'

import { createSpaceJob } from './createSpaceJob'

const database = {} as Database
const message = (data: unknown) => ({ id: 'id', name: 'SpaceJob', data })

describe('createSpaceJob', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('delivers data of its shape, and nothing else', async () => {
    const deliver = vi.fn().mockResolvedValue(undefined)
    const job = createSpaceJob(
      'SpaceJob',
      z.object({ spaceId: z.number() }),
      async () => deliver
    )
    await job(database, message({ spaceId: 'one' }))
    expect(deliver).not.toHaveBeenCalled()
    await job(database, message({ spaceId: 1 }))
    expect(deliver.mock.calls).toEqual([[database, { spaceId: 1 }]])

    deliver.mockRejectedValue(new Error('database down'))
    await expect(job(database, message({ spaceId: 1 }))).rejects.toThrow(
      'database down'
    )
  })

  it('is dropped with a warning only where the ESM packages cannot load', async () => {
    const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
    let error: Error = Object.assign(new Error('require() of ES Module'), {
      code: 'ERR_REQUIRE_ESM'
    })
    const job = createSpaceJob('SpaceJob', z.object({}), async () => {
      throw error
    })
    await job(database, message({}))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toMatchObject({ name: 'SpaceJob' })

    error = new Error('disk full')
    await expect(job(database, message({}))).rejects.toThrow('disk full')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
