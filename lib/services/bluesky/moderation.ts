// Blocks, mutes and reports of Bluesky accounts reach the linked Bluesky
// account too, as the person would do in Bluesky's own app: a block is an
// app.bsky.graph.block record in their repo (public, as all Bluesky blocks
// are), a mute is the AppView's private muteActor, and a report goes to
// Bluesky's moderation service. A link that lacks the scope for one (an OAuth
// link made before it was asked for) leaves it here only; the dialogs and
// Settings › Other networks ask it to sign in again.
import { randomUUID } from 'node:crypto'

import type { ReportCategory } from '@/lib/database/domains/report/types'
import type { Database } from '@/lib/database/types'
import {
  SEND_BLUESKY_REPORT_JOB_NAME,
  SYNC_BLUESKY_RELATION_JOB_NAME
} from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from './agent'
import {
  type BlueskyOptionalFeature,
  createBlueskyLock,
  readStoredBlueskySession,
  storedSessionAllows
} from './client'
import { isBlueskyAllowed } from './policy'
import {
  blueskyDidFromActorId,
  blueskyPostUriFromId,
  parseAtUri
} from './records'

const BLOCK_COLLECTION = 'app.bsky.graph.block'
const REPORT_NSID = 'com.atproto.moderation.createReport'

export type BlueskyRelationKind = 'block' | 'mute'

/**
 * Whether the account linked to `actorId` lets this server use `feature` on
 * Bluesky: a hosted account and an app password always do, an OAuth link when
 * its grant holds that feature's scope.
 */
export const canUseBlueskyFeature = async (
  database: Database,
  actorId: string,
  feature: BlueskyOptionalFeature
) => {
  const account = await database.getBlueskyAccount({ actorId })
  if (!account) return false
  if (account.authType !== 'oauth') return true
  const stored = await readStoredBlueskySession(database, account.did)
  return Boolean(stored && storedSessionAllows(stored, feature))
}

const FEATURE_OF_KIND: Record<BlueskyRelationKind, BlueskyOptionalFeature> = {
  block: 'blocks',
  mute: 'mutes'
}

// A request Bluesky refuses for good (a 4xx: no such account, an invalid
// request) is not retried; an outage (5xx, 429, a timeout) or a 401 (a token
// whose refresh failed for a moment; a session that ended is its own error)
// fails the job so the queue retries it.
const isRefused = (error: unknown) =>
  error instanceof BlueskyRequestError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 408, 429].includes(error.status)

// How many pages of the user's own block records are read to find the ones
// of one account (100 a page).
const MAX_BLOCK_PAGES = 50

/**
 * The record keys of the user's own blocks of `did`. Read from the user's
 * repo, which shows a write at once (the AppView's `viewer.blocking` lags it,
 * so a quick block, unblock and block again would write two records), plus
 * the one `viewer.blocking` names, which may be past the pages read.
 */
const readOwnBlockKeys = async (
  agent: BlueskyAgent,
  did: string,
  // Whether one is enough (a block that exists is kept): stops at the first.
  firstOnly: boolean
): Promise<string[]> => {
  const keys = new Set<string>()
  const own = (uri: unknown) => {
    if (typeof uri !== 'string') return
    const parsed = parseAtUri(uri)
    // Only a record in the user's own repo is theirs to keep or delete.
    if (parsed?.did === agent.did && parsed.collection === BLOCK_COLLECTION) {
      keys.add(parsed.rkey)
    }
  }
  let cursor: string | undefined
  let previousCursor: string | undefined
  for (let page = 0; page < MAX_BLOCK_PAGES; page += 1) {
    const result = await agent.get<{
      records?: { uri?: unknown; value?: { subject?: unknown } }[]
      cursor?: string
    }>('com.atproto.repo.listRecords', {
      repo: agent.did,
      collection: BLOCK_COLLECTION,
      limit: 100,
      cursor
    })
    const records = result?.records ?? []
    for (const record of records) {
      if (record.value?.subject === did) own(record.uri)
    }
    if (firstOnly && keys.size > 0) return [...keys]
    cursor = typeof result?.cursor === 'string' ? result.cursor : undefined
    // A page can be empty and still go on (a hosted repo skips records it
    // cannot read): only the cursor ends the list.
    if (!cursor || cursor === previousCursor) break
    previousCursor = cursor
  }
  try {
    const profile = await agent.get<{ viewer?: { blocking?: unknown } }>(
      'app.bsky.actor.getProfile',
      { actor: did }
    )
    own(profile?.viewer?.blocking)
  } catch (error) {
    // An account Bluesky cannot show (gone, taken down) has no viewer state;
    // the repo above still has its blocks.
    if (!isRefused(error)) throw error
  }
  return [...keys]
}

const syncBlock = async (
  database: Database,
  agent: BlueskyAgent,
  actorId: string,
  targetActorId: string,
  did: string
) => {
  const block = await database.getBlock({ actorId, targetActorId })
  const keys = await readOwnBlockKeys(agent, did, Boolean(block))
  if (block) {
    if (keys.length > 0) return
    await agent.post('com.atproto.repo.createRecord', {
      repo: agent.did,
      collection: BLOCK_COLLECTION,
      record: {
        $type: BLOCK_COLLECTION,
        subject: did,
        createdAt: new Date().toISOString()
      }
    })
    return
  }
  for (const rkey of keys) {
    try {
      await agent.post('com.atproto.repo.deleteRecord', {
        repo: agent.did,
        collection: BLOCK_COLLECTION,
        rkey
      })
    } catch (error) {
      // Already gone (removed in another app meanwhile).
      if (
        !(error instanceof BlueskyRequestError) ||
        error.error !== 'RecordNotFound'
      ) {
        throw error
      }
    }
  }
}

const syncMute = async (
  database: Database,
  agent: BlueskyAgent,
  actorId: string,
  targetActorId: string,
  did: string
) => {
  const mute = await database.getMute({ actorId, targetActorId })
  // Bluesky's mutes have no end, so only a mute without one is sent; a mute
  // with an end (or none) unmutes there. The routes queue this only when a
  // mute without an end was made, replaced or removed here, so a mute made
  // in Bluesky's own app is never undone by a timed mute here.
  await agent.post(
    mute && mute.endsAt === null
      ? 'app.bsky.graph.muteActor'
      : 'app.bsky.graph.unmuteActor',
    { actor: did }
  )
}

/**
 * Makes the linked Bluesky account's block or mute of a Bluesky account match
 * this server's: blocked here, blocked there (adopting a block made in
 * another app); unblocked here, that block deleted. Reads the state under a
 * lock when it runs, so a duplicate or late job writes the latest state.
 */
export const syncBlueskyRelation = async (
  database: Database,
  actorId: string,
  targetActorId: string,
  kind: BlueskyRelationKind
): Promise<void> => {
  const did = blueskyDidFromActorId(targetActorId)
  if (!did || !(await isBlueskyAllowed(database))) return
  if (!(await canUseBlueskyFeature(database, actorId, FEATURE_OF_KIND[kind]))) {
    logger.info({
      message: `Bluesky ${kind} stays here: the link has not allowed it`,
      actorId
    })
    return
  }
  const actor = await database.getActorFromId({ id: actorId })
  if (!actor) return
  const agent = await getBlueskyAgent(database, actor)
  if (!agent || agent.did === did) return
  try {
    await createBlueskyLock(database)(
      `bluesky-relation:${kind}:${actorId}:${targetActorId}`,
      () =>
        kind === 'block'
          ? syncBlock(database, agent, actorId, targetActorId, did)
          : syncMute(database, agent, actorId, targetActorId, did)
    )
  } catch (error) {
    if (!isRefused(error)) throw error
    // Retrying a refusal changes nothing: reported, and the next change of
    // this block or mute writes the whole state again.
    logger.error({
      message: `Bluesky refused the ${kind}`,
      actorId,
      targetActorId,
      err: toLoggableError(error)
    })
  }
}

/**
 * Queues a sync of a block or mute change of a Bluesky account. Never throws:
 * the change here stands, and a failed queue is logged as an error (the next
 * change of the same block or mute writes the whole state again).
 */
export const enqueueBlueskyRelationSync = async (
  database: Database,
  actorId: string,
  targetActorId: string,
  kind: BlueskyRelationKind
) => {
  if (!blueskyDidFromActorId(targetActorId)) return
  try {
    if (!(await database.getBlueskyAccount({ actorId }))) return
    await getQueue().publish({
      id: getHashFromString(
        `${actorId}#bluesky-${kind}:${targetActorId}:${randomUUID()}`
      ),
      name: SYNC_BLUESKY_RELATION_JOB_NAME,
      data: { actorId, targetActorId, kind }
    })
  } catch (error) {
    logger.error({
      message: `Could not queue a Bluesky ${kind} change`,
      actorId,
      targetActorId,
      err: toLoggableError(error)
    })
  }
}

// Mastodon's report categories in Bluesky's reasons.
const REASON_OF_CATEGORY: Record<ReportCategory, string> = {
  spam: 'com.atproto.moderation.defs#reasonSpam',
  violation: 'com.atproto.moderation.defs#reasonViolation',
  legal: 'com.atproto.moderation.defs#reasonViolation',
  other: 'com.atproto.moderation.defs#reasonOther'
}

/**
 * The subject a report sends to Bluesky: the first reported post of the
 * account that is stored here (its record's uri and cid), else the account.
 */
const reportSubject = async (
  database: Database,
  did: string,
  statusIds: string[]
) => {
  for (const statusId of statusIds) {
    const uri = blueskyPostUriFromId(statusId)
    if (!uri || parseAtUri(uri)?.did !== did) continue
    const record = await database.getBlueskyRecordByStatusId({ statusId })
    if (record?.uri === uri && record.cid) {
      return { $type: 'com.atproto.repo.strongRef', uri, cid: record.cid }
    }
  }
  return { $type: 'com.atproto.admin.defs#repoRef', did }
}

/**
 * Sends a report of a Bluesky account or post, filed here with `forward`, to
 * Bluesky's moderation service from the reporter's linked account. Its
 * moderators see the reporter's Bluesky handle.
 */
export const sendBlueskyReport = async (
  database: Database,
  reportId: string
): Promise<void> => {
  const report = await database.getReportById({ reportId })
  if (!report?.forward) return
  const did = blueskyDidFromActorId(report.targetActorId)
  if (!did || !(await isBlueskyAllowed(database))) return
  if (!(await canUseBlueskyFeature(database, report.actorId, 'reports'))) {
    logger.info({
      message: 'Bluesky report stays here: the link has not allowed it',
      actorId: report.actorId
    })
    return
  }
  const actor = await database.getActorFromId({ id: report.actorId })
  if (!actor) return
  const agent = await getBlueskyAgent(database, actor)
  if (!agent || agent.did === did) return
  const reason = report.comment.trim()
  let answer: unknown
  try {
    answer = await agent.post<unknown>(REPORT_NSID, {
      reasonType: REASON_OF_CATEGORY[report.category],
      ...(reason ? { reason } : {}),
      subject: await reportSubject(database, did, report.statusIds)
    })
  } catch (error) {
    if (!isRefused(error)) throw error
    // Retrying a refusal changes nothing; the report stays here for this
    // server's moderators.
    logger.error({
      message: 'Bluesky moderation refused the report',
      actorId: report.actorId,
      reportId,
      err: toLoggableError(error)
    })
    return
  }
  logger.info({
    message: 'Report sent to Bluesky moderation',
    actorId: report.actorId,
    reportId,
    blueskyReportId: isRecord(answer) ? answer.id : undefined
  })
}

/** Queues a report's copy to Bluesky's moderators. Never throws. */
export const enqueueBlueskyReport = async (
  database: Database,
  reportId: string,
  actorId: string
) => {
  try {
    if (!(await database.getBlueskyAccount({ actorId }))) return
    await getQueue().publish({
      id: getHashFromString(`bluesky-report:${reportId}`),
      name: SEND_BLUESKY_REPORT_JOB_NAME,
      data: { reportId }
    })
  } catch (error) {
    logger.error({
      message: 'Could not queue a report to Bluesky moderation',
      actorId,
      reportId,
      err: toLoggableError(error)
    })
  }
}
