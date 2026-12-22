import type { z } from 'zod'

import type { Database } from '@/lib/database/types'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { isCommonJsLoadError } from '@/lib/jobs/isCommonJsLoadError'
import { JobHandle } from '@/lib/services/queue/type'
import { logger } from '@/lib/utils/logger'

/**
 * A job that calls another server about an atproto space. It holds ids, revs
 * and times only, and `load`s what delivers it, which reads everything else:
 * that needs the ESM-only atproto packages, so the standalone CommonJS worker
 * drops the job.
 */
export const createSpaceJob = <T>(
  name: string,
  schema: z.ZodType<T>,
  load: () => Promise<(database: Database, data: T) => Promise<void>>
): JobHandle =>
  createJobHandle(name, async (database, message) => {
    const parsed = schema.safeParse(message.data)
    if (!parsed.success) return

    let deliver: Awaited<ReturnType<typeof load>>
    try {
      deliver = await load()
    } catch (error) {
      if (!isCommonJsLoadError(error)) throw error
      logger.warn({
        name,
        message:
          'A Spaces call to another server needs the app process queue; dropping the job in this worker'
      })
      return
    }
    await deliver(database, parsed.data)
  })
