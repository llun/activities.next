// Who may quote a post's Bluesky copy: an app.bsky.feed.postgate record beside
// the copy (same rkey), as Bluesky's own app writes it. A post here that only
// followers, or nobody, may quote has a copy nobody may quote on Bluesky (it
// has no followers-only rule); a public one has no rule. The gate is written
// with the copy, rewritten when the post's quote setting changes and deleted
// with the copy (deleteBlueskyCrosspostJob). Any detached quotes the gate
// lists, and any other key, are kept.
import type { Database } from '@/lib/database/types'
import { SYNC_BLUESKY_POSTGATE_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { getEffectiveQuoteApprovalPolicy } from '@/lib/services/quotes/quotePolicy'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  type BlueskyAgent,
  BlueskyRequestError,
  BlueskyUnexpectedAnswerError,
  getBlueskyAgent
} from './agent'
import {
  createBlueskyLock,
  readStoredBlueskySession,
  storedSessionAllows
} from './client'
import { isBlueskyAllowed } from './policy'
import { parseAtUri } from './records'

export const POSTGATE_COLLECTION = 'app.bsky.feed.postgate'
const POST_COLLECTION = 'app.bsky.feed.post'
export const POSTGATE_DISABLE_RULE = 'app.bsky.feed.postgate#disableRule'
export const BLUESKY_POSTGATE_LOCK_PREFIX = 'bluesky-postgate:'

const isDisableRule = (rule: unknown) =>
  isRecord(rule) && rule.$type === POSTGATE_DISABLE_RULE

const isNotFound = (error: unknown) =>
  error instanceof BlueskyRequestError &&
  (error.error === 'RecordNotFound' || error.status === 404)

/**
 * Whether the account linked to `actorId` lets this server write quote
 * settings: a hosted account and an app password always do, an OAuth link
 * when its grant holds the postgate scope (a link made before it signs in
 * again, which Settings › Other networks asks for).
 */
export const canWriteBlueskyQuoteSettings = async (
  database: Database,
  actorId: string
) => {
  const account = await database.getBlueskyAccount({ actorId })
  if (!account) return false
  if (account.authType !== 'oauth') return true
  const stored = await readStoredBlueskySession(database, account.did)
  return Boolean(stored && storedSessionAllows(stored, 'quoteSettings'))
}

const readPostgate = async (
  agent: BlueskyAgent,
  did: string,
  rkey: string
): Promise<{ cid: string; value: Record<string, unknown> } | null> => {
  let found: { cid?: unknown; value?: unknown }
  try {
    found = await agent.get<{ cid?: unknown; value?: unknown }>(
      'com.atproto.repo.getRecord',
      { repo: did, collection: POSTGATE_COLLECTION, rkey }
    )
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
  if (typeof found?.cid !== 'string' || !isRecord(found.value)) {
    throw new BlueskyUnexpectedAnswerError('com.atproto.repo.getRecord')
  }
  return { cid: found.cid, value: found.value }
}

/**
 * Brings the quote settings of a status's Bluesky copy in line with who may
 * quote it here. Does nothing until the copy is posted, for a copy of another
 * account than the one linked now, or for a link without the postgate scope.
 */
export const syncBlueskyPostgate = async (
  database: Database,
  statusId: string
): Promise<void> => {
  const [status, crosspost] = await Promise.all([
    database.getStatus({ statusId, withReplies: false }),
    database.getBlueskyCrosspost({ statusId })
  ])
  if (!status || crosspost?.state !== 'posted' || !crosspost.uri) return
  const at = parseAtUri(crosspost.uri)
  if (!at || at.collection !== POST_COLLECTION) return
  const account = await database.getBlueskyAccount({ actorId: status.actorId })
  if (account?.did !== at.did) return
  if (!(await isBlueskyAllowed(database))) return
  if (!(await canWriteBlueskyQuoteSettings(database, status.actorId))) {
    logger.info({
      message:
        'Skipped the quote settings of a Bluesky copy: the link has no postgate scope',
      statusId
    })
    return
  }
  const actor = await database.getActorFromId({ id: status.actorId })
  if (!actor) return
  const agent = await getBlueskyAgent(database, actor)
  if (!agent || agent.did !== at.did) return

  await createBlueskyLock(database)(
    `${BLUESKY_POSTGATE_LOCK_PREFIX}${crosspost.uri}`,
    async () => {
      // Read again under the lock: the setting may have changed meanwhile,
      // and a copy deleted meanwhile (narrowed, say) must get no new gate.
      const [current, row] = await Promise.all([
        database.getStatus({ statusId, withReplies: false }),
        database.getBlueskyCrosspost({ statusId })
      ])
      if (!current || row?.state !== 'posted' || row.uri !== crosspost.uri) {
        return
      }
      const disabled = getEffectiveQuoteApprovalPolicy(current) !== 'public'
      const existing = await readPostgate(agent, at.did, at.rkey)
      const rules = Array.isArray(existing?.value.embeddingRules)
        ? existing.value.embeddingRules
        : []
      if (rules.some(isDisableRule) === disabled) return
      if (!existing) {
        await agent.post('com.atproto.repo.createRecord', {
          repo: at.did,
          collection: POSTGATE_COLLECTION,
          rkey: at.rkey,
          record: {
            $type: POSTGATE_COLLECTION,
            createdAt: new Date().toISOString(),
            post: crosspost.uri,
            embeddingRules: [{ $type: POSTGATE_DISABLE_RULE }]
          }
        })
        return
      }
      await agent.post('com.atproto.repo.putRecord', {
        repo: at.did,
        collection: POSTGATE_COLLECTION,
        rkey: at.rkey,
        record: {
          ...existing.value,
          $type: POSTGATE_COLLECTION,
          post: crosspost.uri,
          embeddingRules: disabled
            ? [...rules, { $type: POSTGATE_DISABLE_RULE }]
            : rules.filter((rule) => !isDisableRule(rule))
        },
        // A gate changed elsewhere meanwhile fails here; the retry reads it.
        swapRecord: existing.cid
      })
    }
  )
}

/**
 * Deletes the quote settings beside a deleted copy. Best effort: a gate left
 * behind names a post that is gone and changes nothing.
 */
export const deleteBlueskyPostgate = async (
  agent: BlueskyAgent,
  postUri: string
) => {
  const at = parseAtUri(postUri)
  if (!at || at.collection !== POST_COLLECTION) return
  try {
    await agent.post('com.atproto.repo.deleteRecord', {
      repo: at.did,
      collection: POSTGATE_COLLECTION,
      rkey: at.rkey
    })
  } catch (error) {
    if (isNotFound(error)) return
    logger.info({
      message: 'Could not delete the quote settings of a deleted Bluesky copy',
      uri: postUri,
      err: toLoggableError(error)
    })
  }
}

/**
 * Gives a copy just posted the quote settings of its post, when it has any.
 * Never throws: a failure queues another try rather than failing the copy.
 * Read after the copy is recorded as posted, so a setting changed before that
 * is seen here and one changed after it queues its own sync.
 */
export const writeNewCopyPostgate = async (
  database: Database,
  statusId: string
) => {
  try {
    const status = await database.getStatus({ statusId, withReplies: false })
    if (!status || getEffectiveQuoteApprovalPolicy(status) === 'public') return
    await syncBlueskyPostgate(database, statusId)
  } catch (error) {
    logger.info({
      message: 'Could not write the quote settings of a new Bluesky copy',
      statusId,
      err: toLoggableError(error)
    })
    await enqueueBlueskyPostgateSync(database, statusId).catch(
      (queueError: unknown) => {
        // The copy is posted and stays quotable on Bluesky: an error, so it
        // is reported, not a note.
        logger.error({
          message:
            'Could not queue the quote settings of a new Bluesky copy; it stays quotable on Bluesky',
          statusId,
          err: toLoggableError(queueError)
        })
      }
    )
  }
}

/**
 * Queues a sync of a status's copy's quote settings, when it has a posted
 * copy. Throws when the queue does, as the post's own update job does, so
 * the caller fails rather than leave the copy quotable unseen.
 */
export const enqueueBlueskyPostgateSync = async (
  database: Database,
  statusId: string
) => {
  const crosspost = await database.getBlueskyCrosspost({ statusId })
  if (crosspost?.state !== 'posted') return
  await getQueue().publish({
    // Every change is its own job, so a later change is never folded into an
    // earlier one already run.
    id: getHashFromString(`${statusId}#postgate:${crypto.randomUUID()}`),
    name: SYNC_BLUESKY_POSTGATE_JOB_NAME,
    data: { statusId }
  })
}
