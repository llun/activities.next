import { TID } from '@atproto/common'
import { lexToJson } from '@atproto/lex-json'
import { LtHash, spaceHostAud } from '@atproto/space'
import type { DidString } from '@atproto/syntax'

import { isPdsSpacesAllowedOnDomain } from '@/lib/config/blueskyPds'
import type { PdsSpace } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { NOTIFY_SPACE_REPO_UPDATE_JOB_NAME } from '@/lib/jobs/names'
import { getEffectivePdsRepoStatus } from '@/lib/services/pds/effectiveStatus'
import { PdsError } from '@/lib/services/pds/errors'
import { isHostedPdsRepo } from '@/lib/services/pds/moved'
import {
  isResolvableDid,
  isTransientStatus,
  outsideServiceFetch,
  readErrorCode,
  resolveOutsideServiceOrigin
} from '@/lib/services/pds/outsideService'
import {
  consumePdsOutsideLookupRateLimit,
  consumePdsSpaceNotifySendRateLimit
} from '@/lib/services/pds/rateLimit'
import { fetchAtprotoService } from '@/lib/services/pds/serviceAuth'
import { loadPdsRepoKeypair } from '@/lib/services/pds/serviceProxy'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { toSpaceRef } from './ref'
import { queuePdsSpaceUpdate } from './syncers'
import { recordPdsSpaceRepoUpdate } from './writers'

// Telling a space's authority, on another server, that an account hosted here
// wrote to its own repo in the space (`com.atproto.space.notifyRepoUpdate`).
// When the authority is hosted here and an app manages the space, the job is
// what asks that app and counts the writer, so that no commit waits for it.
// The space's URI, the authority's address and the token are never queued or
// logged.

const NOTIFY_METHOD = 'com.atproto.space.notifyRepoUpdate'
const NOTIFY_TIMEOUT_MS = 10_000
// An accepted notice has no answer body, a refused one a short error.
const NOTIFY_MAX_BODY_BYTES = 16 * 1024

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const RETRY_WINDOW_MS = 24 * HOUR_MS

export type PdsSpaceRepoUpdateJob = {
  spaceId: number
  did: string
  /** When the commit was made, in milliseconds; a retry keeps it. */
  firstAttemptAt: number
}

/**
 * Where a space's authority is: `here` when this server hosts its spaces,
 * `elsewhere` when another server is to be told of a write, and `unserved` for
 * one that hears of nothing: an account hosted here that may not use Spaces, or
 * a DID no directory or host is ever asked about.
 */
export const findPdsSpaceAuthority = async (
  database: Database,
  authorityDid: string
): Promise<'here' | 'unserved' | 'elsewhere'> => {
  const repo = await database.getPdsRepo({ did: authorityDid })
  if (!isHostedPdsRepo(repo)) {
    return isResolvableDid(authorityDid) ? 'elsewhere' : 'unserved'
  }
  return isPdsSpacesAllowedOnDomain(repo.domain, authorityDid)
    ? 'here'
    : 'unserved'
}

// `attempt` tells this publish from every other of the job's space, so that a
// queue that knows ids runs one published twice once.
const publish = async (
  job: PdsSpaceRepoUpdateJob,
  attempt: string,
  delaySeconds = 0
) => {
  await getQueue().publish({
    id: getHashFromString(
      `${job.did}#space-repo-update/${job.spaceId}/${job.firstAttemptAt}/${attempt}`
    ),
    name: NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
    data: job,
    ...(delaySeconds > 0 ? { delaySeconds } : {})
  })
}

const revTimeMs = (rev: string) =>
  Math.ceil(TID.fromStr(rev).timestamp() / 1000)

/**
 * Queues the notice of the commit `rev` to the space's authority. The commit
 * stands, so a queue that refuses the job fails nothing; the authority then
 * hears of the account's next write.
 */
export const queuePdsSpaceRepoUpdate = async ({
  did,
  spaceId,
  rev
}: {
  did: string
  spaceId: number
  rev: string
}): Promise<void> => {
  try {
    // Never before the rev's own time, which can run ahead of the clock:
    // `isSuperseded` compares the two.
    const firstAttemptAt = Math.max(Date.now(), revTimeMs(rev))
    // The rev is the commit's own: two commits can share a `firstAttemptAt`.
    await publish({ spaceId, did, firstAttemptAt }, rev)
  } catch (error) {
    logger.error({
      message: 'Could not queue a Spaces write notice',
      did,
      spaceId,
      err: toLoggableError(error)
    })
  }
}

// A commit made after this job's has a job of its own, which sends the same
// state: only the newest write's job goes on, so an authority that is down
// costs one chain of retries per space and not one per write.
const isSuperseded = (space: PdsSpace, firstAttemptAt: number) =>
  revTimeMs(space.rev as string) > firstAttemptAt

// 1 minute, 10 minutes, then every hour after the commit; null once the next
// try would be a day after it. The first two are told apart by the time gone,
// with room for a queue that runs a job a little early.
const nextDelaySeconds = (firstAttemptAt: number): number | null => {
  const elapsed = Date.now() - firstAttemptAt
  let delay = HOUR_MS
  if (elapsed < MINUTE_MS / 2) delay = MINUTE_MS
  else if (elapsed < 5 * MINUTE_MS) delay = 10 * MINUTE_MS
  return elapsed + delay >= RETRY_WINDOW_MS ? null : delay / 1000
}

type Attempt = { done: true } | { done: false; reason: string }

const retry = (reason: string): Attempt => ({ done: false, reason })

// The authority's answer about this account and space, a personal space's
// refusal of a foreign writer for one: asking again changes nothing.
const refused = ({ did, id }: PdsSpace, statusCode: number): Attempt => {
  logger.info({
    message: 'A Spaces write notice was refused',
    did,
    spaceId: id,
    statusCode
  })
  return { done: true }
}

const digestOf = (space: PdsSpace) =>
  new LtHash(space.setHash as Buffer).digest()

// What the authority does with the notice, when this server is the authority's.
const recordHere = async (
  database: Database,
  space: PdsSpace
): Promise<Attempt> => {
  try {
    const update = await recordPdsSpaceRepoUpdate(database, null, {
      ref: toSpaceRef(space.uri),
      did: space.did,
      repoRev: space.rev as string,
      data: digestOf(space)
    })
    await queuePdsSpaceUpdate(database, update)
    return { done: true }
  } catch (error) {
    if (!(error instanceof PdsError)) throw error
    return isTransientStatus(error.statusCode)
      ? retry(error.code)
      : refused(space, error.statusCode)
  }
}

// One try. Everything but an answer that settles the notice is retried.
const send = async (database: Database, space: PdsSpace): Promise<Attempt> => {
  const { did, authorityDid } = space
  const origin = await resolveOutsideServiceOrigin(
    authorityDid,
    'atproto_pds',
    did,
    () => consumePdsOutsideLookupRateLimit(database, did),
    { isPrivate: true }
  )
  if (origin === null) return retry('no address')
  if (typeof origin !== 'string') return retry('lookup budget spent')

  const keypair = await loadPdsRepoKeypair(database, did)
  // Spent last, so a try that calls nobody costs nothing.
  if (!(await consumePdsSpaceNotifySendRateLimit(database, did)).allowed) {
    return retry('send budget spent')
  }
  let statusCode: number
  try {
    const answer = await fetchAtprotoService({
      origin,
      path: `/xrpc/${NOTIFY_METHOD}`,
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        space: space.uri,
        repo: did,
        repoRev: space.rev,
        data: lexToJson(digestOf(space))
      }),
      auth: {
        keypair,
        iss: did,
        aud: spaceHostAud(authorityDid as DidString),
        lxm: NOTIFY_METHOD
      },
      maxBodyBytes: NOTIFY_MAX_BODY_BYTES,
      timeoutInMilliseconds: NOTIFY_TIMEOUT_MS,
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
      fetch: outsideServiceFetch
    })
    statusCode = answer.statusCode
  } catch (error) {
    return retry(readErrorCode(error) ?? 'request failed')
  }
  if (statusCode >= 200 && statusCode < 300) return { done: true }
  if (statusCode >= 400 && !isTransientStatus(statusCode)) {
    return refused(space, statusCode)
  }
  return retry(`status ${statusCode}`)
}

/**
 * Gives the space's authority the account's current rev and set hash, and queues
 * the next try when that fails. Nothing is sent once a newer commit has its
 * own job, or the account, its copy of the space or its access to Spaces is
 * gone. A database failure is thrown, for the queue to run the job again.
 */
export const deliverPdsSpaceRepoUpdate = async (
  database: Database,
  job: PdsSpaceRepoUpdateJob
): Promise<void> => {
  const { spaceId, did, firstAttemptAt } = job
  const space = await database.getPdsSpaceById({ spaceId })
  if (
    !space ||
    space.did !== did ||
    space.deletedAt !== null ||
    !space.rev ||
    !space.setHash ||
    isSuperseded(space, firstAttemptAt)
  ) {
    return
  }
  const repo = await database.getPdsRepo({ did })
  if (!isHostedPdsRepo(repo) || !isPdsSpacesAllowedOnDomain(repo.domain, did)) {
    return
  }
  // An authority hosted here is never called over the network.
  const authority = await findPdsSpaceAuthority(database, space.authorityDid)
  if (authority === 'unserved') return

  // The commit is told once the account is back.
  const isActive =
    (await getEffectivePdsRepoStatus(database, repo)) === 'active'
  const attempt = isActive
    ? await (authority === 'here' ? recordHere : send)(database, space)
    : retry('account inactive')
  if (attempt.done) return
  const about = { did, spaceId, reason: attempt.reason }
  const delaySeconds = nextDelaySeconds(firstAttemptAt)
  if (delaySeconds === null) {
    // The authority's list stays behind until the account's next write there.
    logger.warn({
      message: 'A Spaces write notice could not be delivered',
      ...about
    })
    return
  }
  logger.info({ message: 'A Spaces write notice will be sent again', ...about })
  // The minute the retry is due in.
  const due = Math.floor((Date.now() + delaySeconds * 1000) / MINUTE_MS)
  await publish(job, String(due), delaySeconds)
}
