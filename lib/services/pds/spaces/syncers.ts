import { lexToJson } from '@atproto/lex-json'

import { isPdsSpacesAllowedOnDomain } from '@/lib/config/blueskyPds'
import type {
  PdsSpace,
  PdsSpaceNotices,
  PdsSpaceNotifyRegistration,
  PdsSpaceUpdate,
  PdsSpaceWriter
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import {
  DELIVER_SPACE_NOTICES_JOB_NAME,
  DELIVER_SPACE_UPDATE_JOB_NAME
} from '@/lib/jobs/names'
import {
  MAX_PDS_SPACE_REGISTRATIONS,
  PDS_SPACE_NOTICE_WINDOW_MS
} from '@/lib/services/pds/constants'
import { getEffectivePdsRepoStatus } from '@/lib/services/pds/effectiveStatus'
import {
  isTransientStatus,
  outsideServiceFetch,
  readErrorCode,
  toPublicHttpsOrigin
} from '@/lib/services/pds/outsideService'
import { consumePdsSpaceSyncerCallRateLimit } from '@/lib/services/pds/rateLimit'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { isHostedPdsRepo } from './notify'

// Telling the sync services registered for a space hosted here
// (`authorizeSpaceSync`) about it, with `com.atproto.space.notifySpaceUpdate`:
//
// - an update (a write, or a writer removed) goes to each live registration
//   once, best effort: a service that missed one sees the gap in
//   `prevSpaceRev`, or a newer `spaceRev` when it renews, and asks
//   `listWriters`;
// - a notice (the space was deleted, or the registration lapsed) is stored on
//   its registration and tried again for `PDS_SPACE_NOTICE_WINDOW_MS`.
//
// Endpoints are chosen by whoever registered them and tokens are secrets: jobs
// hold ids, revs and times, and logs hold counts and codes.

const METHOD = 'com.atproto.space.notifySpaceUpdate'
const TIMEOUT_MS = 10_000
// Only the status is read.
const MAX_BODY_BYTES = 1024
// The reference PDS's.
const CONCURRENCY = 50
// One run of the notices job, so a queue's time limit never cuts it short.
const NOTICES_PER_RUN = 200

const MINUTE_SECONDS = 60
const HOUR_SECONDS = 60 * MINUTE_SECONDS
// The reference PDS's; the last one repeats.
const NOTICE_RETRY_DELAYS_SECONDS = [
  MINUTE_SECONDS,
  10 * MINUTE_SECONDS,
  HOUR_SECONDS,
  6 * HOUR_SECONDS,
  12 * HOUR_SECONDS
]

export type PdsSpaceNoticesJob = PdsSpaceNotices & {
  /** How many times these notices have been tried. */
  attempt: number
}

const publishNotices = (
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

const logUnqueued = (spaceId: number, error: unknown) =>
  logger.error({
    message: 'Could not queue a call to the services that sync a space',
    spaceId,
    err: toLoggableError(error)
  })

/**
 * Queues an update for the space's sync services, when it has any. The change
 * stands, so nothing here fails the call that made it.
 */
export const queuePdsSpaceUpdate = async (
  database: Database,
  update: PdsSpaceUpdate | null
): Promise<void> => {
  if (!update) return
  const { spaceId, spaceRev } = update
  try {
    // Asked after the change was stored: a service that registers later reads
    // this `spaceRev`, or a newer one, in the answer.
    if (!(await database.hasPdsSpaceUpdateAudience({ spaceId }))) return
    await getQueue().publish({
      id: getHashFromString(`${spaceId}#space-update/${spaceRev}`),
      name: DELIVER_SPACE_UPDATE_JOB_NAME,
      data: update
    })
  } catch (error) {
    logUnqueued(spaceId, error)
  }
}

/** Queues the first try of notices stored on a space's registrations. */
export const queuePdsSpaceNotices = async (
  notices: PdsSpaceNotices | null
): Promise<void> => {
  if (!notices) return
  try {
    await publishNotices({ ...notices, attempt: 0 })
  } catch (error) {
    logUnqueued(notices.spaceId, error)
  }
}

// `suspended` while the authority is turned off, taken down or not allowed
// Spaces: its spaces are too, and may come back. `gone` once it is not here.
const readAuthorityState = async (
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

type Outcome =
  { result: 'accepted' } | { result: 'refused' | 'failed'; reason: string }

const post = async (
  { endpoint, token }: PdsSpaceNotifyRegistration,
  space: string,
  update: Record<string, unknown>
): Promise<Outcome> => {
  try {
    const { statusCode } = await outsideServiceFetch({
      url: `${endpoint}/xrpc/${METHOD}`,
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ space, token, update }),
      maxRedirects: 0,
      allowCrossHostRedirects: false,
      maxBodyBytes: MAX_BODY_BYTES,
      onBodyTooLarge: 'truncate',
      timeoutInMilliseconds: TIMEOUT_MS,
      // One deadline for the whole call: the timeout above is per phase.
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (statusCode >= 200 && statusCode < 300) return { result: 'accepted' }
    const isFinal = statusCode >= 400 && !isTransientStatus(statusCode)
    return {
      result: isFinal ? 'refused' : 'failed',
      reason: `status ${statusCode}`
    }
  } catch (error) {
    return {
      result: 'failed',
      reason: readErrorCode(error) ?? 'request failed'
    }
  }
}

/**
 * Calls each registration once, `CONCURRENCY` at a time, and answers what came
 * of each. A host is called for its first registration before any host is for
 * its second, so one with many slow ones holds up only itself.
 */
const callSyncers = async (
  database: Database,
  space: PdsSpace,
  registrations: PdsSpaceNotifyRegistration[],
  update: Record<string, unknown>
): Promise<Map<number, Outcome>> => {
  const outcomes = new Map<number, Outcome>()
  const byOrigin = new Map<string, PdsSpaceNotifyRegistration[]>()
  for (const registration of registrations) {
    const { id, endpoint } = registration
    // Stored as such an origin; asked again, whatever wrote the row.
    if (toPublicHttpsOrigin(endpoint) !== endpoint) {
      outcomes.set(id, { result: 'refused', reason: 'unsupported address' })
      continue
    }
    byOrigin.set(endpoint, [...(byOrigin.get(endpoint) ?? []), registration])
  }

  const waiting: { turn: number; registration: PdsSpaceNotifyRegistration }[] =
    []
  for (const [origin, group] of byOrigin) {
    const budget = await consumePdsSpaceSyncerCallRateLimit(database, {
      authority: space.authorityDid,
      space: space.uri,
      origin,
      calls: group.length
    })
    group.forEach((registration, turn) => {
      if (budget.allowed) waiting.push({ turn, registration })
      else {
        outcomes.set(registration.id, {
          result: 'failed',
          reason: 'budget spent'
        })
      }
    })
  }
  waiting.sort((a, b) => a.turn - b.turn)

  const next = waiting.values()
  const work = async () => {
    for (const { registration } of next) {
      outcomes.set(registration.id, await post(registration, space.uri, update))
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, work))
  return outcomes
}

const idsOf = (outcomes: Map<number, Outcome>, result: Outcome['result']) =>
  [...outcomes].filter(([, o]) => o.result === result).map(([id]) => id)

const reasonsOf = (outcomes: Map<number, Outcome>) => [
  ...new Set(
    [...outcomes.values()].flatMap((outcome) =>
      outcome.result === 'accepted' ? [] : [outcome.reason]
    )
  )
]

const toUpdateBody = (
  { writerDid, repoRev, data, removedAt }: PdsSpaceWriter,
  { spaceRev, prevSpaceRev }: PdsSpaceUpdate
): Record<string, unknown> => ({
  ...(removedAt === null
    ? {
        $type: 'com.atproto.space.defs#repoWrite',
        repo: writerDid,
        repoRev,
        data: lexToJson(new Uint8Array(data))
      }
    : { $type: 'com.atproto.space.defs#repoRemoved', repo: writerDid }),
  spaceRev,
  ...(prevSpaceRev === null ? {} : { prevSpaceRev })
})

/**
 * Tells the space's live registrations about one update, and marks the lapsed
 * ones as owed an expiry notice instead. Nothing happens once its writer has a
 * newer change, whose own job says so and more, or while the authority's
 * spaces are suspended: the first update after that finds what lapsed.
 */
export const deliverPdsSpaceUpdate = async (
  database: Database,
  update: PdsSpaceUpdate
): Promise<void> => {
  const { spaceId, spaceRev } = update
  const space = await database.getPdsSpaceById({ spaceId })
  if (!space || space.deletedAt !== null) return
  const writer = await database.getPdsSpaceWriterAt({ spaceId, spaceRev })
  if (!writer) return
  if ((await readAuthorityState(database, space.authorityDid)) !== 'active') {
    return
  }

  const now = Date.now()
  const notices = { spaceId, noticeUntil: now + PDS_SPACE_NOTICE_WINDOW_MS }
  const lapsed = await database.claimLapsedPdsSpaceNotifyRegistrations({
    ...notices,
    now
  })
  if (lapsed > 0) await queuePdsSpaceNotices(notices)

  const outcomes = await callSyncers(
    database,
    space,
    await database.listPdsSpaceNotifyRegistrations({
      spaceId,
      now,
      limit: MAX_PDS_SPACE_REGISTRATIONS
    }),
    toUpdateBody(writer, update)
  )
  const reasons = reasonsOf(outcomes)
  if (reasons.length > 0) {
    logger.info({
      message: 'Some services that sync a space did not take an update',
      spaceId,
      called: outcomes.size,
      accepted: idsOf(outcomes, 'accepted').length,
      reasons
    })
  }
}

// What the space's state says its registrations are owed: a deleted space's
// that it is gone, a live one's that theirs has lapsed, with the `spaceRev` the
// space is at. Null for a space with none, where nothing can have lapsed.
const readNotice = async (
  database: Database,
  space: PdsSpace
): Promise<Record<string, unknown> | null> => {
  if (space.deletedAt !== null) return { $type: `${METHOD}#spaceDeleted` }
  const spaceRev = await database.getPdsSpaceRev({ spaceId: space.id })
  return spaceRev ? { $type: `${METHOD}#registrationExpired`, spaceRev } : null
}

const queueNextTry = async (
  job: PdsSpaceNoticesJob,
  about: Record<string, unknown>
): Promise<void> => {
  const { spaceId, noticeUntil, attempt } = job
  const delaySeconds =
    NOTICE_RETRY_DELAYS_SECONDS[
      Math.min(attempt, NOTICE_RETRY_DELAYS_SECONDS.length - 1)
    ]
  if (Date.now() + delaySeconds * 1000 >= noticeUntil) {
    // Retention deletes the registrations at `noticeUntil`.
    logger.warn({
      message:
        'Gave up telling services that a space is deleted or their registration lapsed',
      spaceId,
      ...about
    })
    return
  }
  logger.info({
    message: 'Services that sync a space will be told again',
    spaceId,
    ...about
  })
  await publishNotices({ ...job, attempt: attempt + 1 }, { delaySeconds })
}

/**
 * Tries the notices once for each registration still owed one, and queues the
 * next try for those that could not be told: after 1 minute, 10 minutes, 1
 * hour, 6 hours, then every 12 hours until `noticeUntil`. A registration that
 * took a deletion notice, or refused either, is deleted; one that took its
 * expiry notice stays lapsed, to hear of the space's deletion. A database
 * failure is thrown, for the queue to run the job again: it then calls only
 * those with nothing recorded for this attempt.
 */
export const deliverPdsSpaceNotices = async (
  database: Database,
  job: PdsSpaceNoticesJob
): Promise<void> => {
  const { spaceId, noticeUntil, attempt } = job
  if (Date.now() >= noticeUntil) return
  const space = await database.getPdsSpaceById({ spaceId })
  if (!space) return
  const listOwed = (tried: number, limit: number) =>
    database.listPdsSpaceNotices({
      spaceId,
      noticeUntil,
      attempt: tried,
      limit
    })
  const state = await readAuthorityState(database, space.authorityDid)
  if (state === 'gone') return
  if (state === 'suspended') {
    if ((await listOwed(attempt, 1)).length > 0) {
      await queueNextTry(job, { reasons: ['account inactive'] })
    }
    return
  }

  const owed = await listOwed(attempt, NOTICES_PER_RUN)
  let reasons: string[] = []
  if (owed.length > 0) {
    const notice = await readNotice(database, space)
    if (!notice) return
    const outcomes = await callSyncers(database, space, owed, notice)
    const accepted = idsOf(outcomes, 'accepted')
    const isDeleted = space.deletedAt !== null
    await database.settlePdsSpaceNotices({
      spaceId,
      noticeUntil,
      attempt,
      delivered: isDeleted ? [] : accepted,
      dropped: [...(isDeleted ? accepted : []), ...idsOf(outcomes, 'refused')],
      failed: idsOf(outcomes, 'failed')
    })
    reasons = reasonsOf(outcomes)
  }
  if (owed.length === NOTICES_PER_RUN) {
    await publishNotices(job, { after: owed[owed.length - 1].id })
    return
  }
  if ((await listOwed(attempt + 1, 1)).length > 0) {
    await queueNextTry(job, { reasons })
  }
}
