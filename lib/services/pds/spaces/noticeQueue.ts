import { isPdsSpacesAllowedOnDomain } from '@/lib/config/blueskyPds'
import type { PdsSpaceNotices } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { DELIVER_SPACE_NOTICES_JOB_NAME } from '@/lib/jobs/names'
import { PDS_SPACE_NOTICE_WINDOW_MS } from '@/lib/services/pds/constants'
import { getEffectivePdsRepoStatus } from '@/lib/services/pds/effectiveStatus'
import { isHostedPdsRepo } from '@/lib/services/pds/moved'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// Queueing the notices stored on a space's registrations (`syncers.ts` sends
// them). Apart from that file so that the maintenance sweep, which also runs
// as CommonJS, needs no ESM-only `@atproto/*` package.

export type PdsSpaceNoticesJob = PdsSpaceNotices & {
  /** How many times these notices have been tried. */
  attempt: number
}

export const publishPdsSpaceNotices = (
  job: PdsSpaceNoticesJob,
  { after = 0, delaySeconds = 0 } = {}
) =>
  getQueue().publish({
    // `after` tells the runs of one attempt apart.
    id: getHashFromString(
      `${job.spaceId}#space-notices/${job.noticeUntil}/${job.attempt}/${after}`
    ),
    name: DELIVER_SPACE_NOTICES_JOB_NAME,
    data: job,
    ...(delaySeconds > 0 ? { delaySeconds } : {})
  })

export const logUnqueuedPdsSpaceCall = (spaceId: number, error: unknown) =>
  logger.error({
    message: 'Could not queue a call to the services that sync a space',
    spaceId,
    err: toLoggableError(error)
  })

/**
 * Queues the first try of notices stored on a space's registrations. One the
 * queue refuses is found again by `requeueLostPdsSpaceNotices`.
 */
export const queuePdsSpaceNotices = async (
  notices: PdsSpaceNotices | null
): Promise<void> => {
  if (!notices) return
  try {
    const { spaceId, noticeUntil } = notices
    await publishPdsSpaceNotices({ spaceId, noticeUntil, attempt: 0 })
  } catch (error) {
    logUnqueuedPdsSpaceCall(notices.spaceId, error)
  }
}

/**
 * `suspended` while the authority is turned off, taken down or not allowed
 * Spaces: its spaces are too, and may come back. `gone` once it is not here.
 */
export const readPdsSpaceAuthorityState = async (
  database: Database,
  did: string
): Promise<'active' | 'suspended' | 'gone'> => {
  const repo = await database.getPdsRepo({ did })
  if (!isHostedPdsRepo(repo)) return 'gone'
  return isPdsSpacesAllowedOnDomain(repo.domain, did) &&
    (await getEffectivePdsRepoStatus(database, repo)) === 'active'
    ? 'active'
    : 'suspended'
}

// How long the first try may wait in a queue before it counts as lost.
const FIRST_TRY_GRACE_MS = 60 * 60 * 1000
const REQUEUED_PER_SWEEP = 500

/**
 * Queues again the notices that were never tried an hour after they were
 * stored: their first publish failed. Only for an authority whose spaces are
 * on, since the job of a suspended one goes on without recording a try: theirs
 * are read past, and wait. Answers how many were queued.
 */
export const requeueLostPdsSpaceNotices = async (
  database: Database,
  { now = Date.now() }: { now?: number } = {}
): Promise<number> => {
  const states = new Map<string, 'active' | 'suspended' | 'gone'>()
  const isActive = async (did: string) => {
    const state =
      states.get(did) ?? (await readPdsSpaceAuthorityState(database, did))
    states.set(did, state)
    return state === 'active'
  }
  let queued = 0
  let cursor: PdsSpaceNotices | undefined
  for (;;) {
    const lost = await database.listUntriedPdsSpaceNotices({
      after: now,
      before: now + PDS_SPACE_NOTICE_WINDOW_MS - FIRST_TRY_GRACE_MS,
      cursor,
      limit: REQUEUED_PER_SWEEP
    })
    for (const { authorityDid, ...notices } of lost) {
      cursor = notices
      if (!(await isActive(authorityDid))) continue
      await queuePdsSpaceNotices(notices)
      queued += 1
      if (queued === REQUEUED_PER_SWEEP) return queued
    }
    if (lost.length < REQUEUED_PER_SWEEP) return queued
  }
}
