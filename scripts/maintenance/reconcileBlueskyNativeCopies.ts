#!/usr/bin/env -S node scripts/run.cjs
/**
 * Stores the native Bluesky copy of every own Bluesky post this server should
 * hold: every post record of each repo hosted here, and every posted
 * cross-post of each outside (OAuth / app password) link, to the DID it holds
 * now, for the accounts the Home sync serves and only while the server allows
 * Bluesky. Each Home sync already stores the newest 50; this fills the history,
 * once. Posts are read from Bluesky's public AppView, 25 per call, and stored
 * the way the Home sync stores them. Idempotent: a stored or tombstoned post
 * is left alone, so a second run changes nothing.
 *
 * Prints one line per post: `stored`, `would store` (dry run), `not returned
 * by the AppView` (not indexed yet, or deleted there), `not stored` (an id too
 * long, a failure), `already stored`, `tombstoned` (its local copy was
 * removed with its fediverse post and stays removed) or `AppView error` (that
 * batch's call failed; the run goes on and a later run asks again).
 *
 * Then repairs the rows written before replies and notifications named the
 * Bluesky copy, each only when the cross-post pair proves it (a posted
 * cross-post with a DID whose copy is stored):
 *   - a Bluesky reply stored under the fediverse post now replies to the copy;
 *   - a like or repost notification from a Bluesky account on the fediverse
 *     post (for its author) is now on the copy, in the copy's group;
 *   - a reply or quote notification from a Bluesky account grouped under the
 *     fediverse post is now grouped under the copy.
 * A like or repost on the post that is also recorded on the copy is removed
 * as a duplicate. Prints `repaired …` / `removed duplicate …` (`would …` in a
 * dry run) or `left … (<why>)` for each. Counters and timestamps are not touched, and a repaired row no longer
 * matches, so a second run changes nothing.
 *
 * Usage:
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts           # dry run
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts --apply   # write
 */
import { loadEnvConfig } from '@next/env'

import { getDatabase, getKysely } from '@/lib/database'
import type { Db } from '@/lib/database/kysely'
import { chunkArray, getWhereInBatchSize } from '@/lib/database/kysely/inList'
import type { Database } from '@/lib/database/types'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import {
  listOwnBlueskyPostUris,
  materializeBlueskyPosts
} from '@/lib/services/bluesky/nativeCopies'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import { parseBlueskyPostView } from '@/lib/services/bluesky/records'
import { getHashFromString } from '@/lib/utils/getHashFromString'

loadEnvConfig(process.cwd(), process.env.NODE_ENV === 'development')

// One AppView call's worth: lines come out as the run goes.
const BATCH_SIZE = 25
// Between AppView calls, to stay well inside its rate limit.
const PAUSE_MS = 500

export type ReconcileSummary = Record<string, number>

export const parseArgs = (args: string[]) => {
  for (const arg of args) {
    if (arg !== '--apply') throw new Error(`Unknown argument: ${arg}`)
  }
  return { apply: args.includes('--apply') }
}

const OUTCOME_LINES = {
  stored: 'stored',
  not_returned: 'not returned by the AppView',
  not_stored: 'not stored'
} as const

export const reconcileBlueskyNativeCopies = async ({
  database,
  db,
  apply,
  log = console.log,
  pauseMs = PAUSE_MS
}: {
  database: Database
  // The repair's rows are read and written directly.
  db: Db
  apply: boolean
  log?: (line: string) => void
  pauseMs?: number
}): Promise<ReconcileSummary> => {
  const summary: ReconcileSummary = {}
  const report = (uri: string, outcome: string) => {
    summary[outcome] = (summary[outcome] ?? 0) + 1
    log(`${outcome}: ${uri}`)
  }
  if (!(await isBlueskyAllowed(database))) {
    log('This server does not allow Bluesky: nothing to do.')
    return summary
  }
  let calls = 0
  const pace = async () => {
    if (calls++ > 0 && pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs))
    }
  }
  // The accounts the Home sync serves (an actor that may act, a live hosted
  // repo or a stored session), each by its viewer: a merged owner's links
  // and cross-posts are its hosting profile's.
  for (const actorId of await database.listBlueskyAccountsToSync()) {
    const account = await database.getBlueskyAccount({ actorId })
    if (!account) continue
    log(`# ${account.did} (${account.authType}) for ${actorId}`)
    const uris = await listOwnBlueskyPostUris(database, { actorId, account })
    for (let start = 0; start < uris.length; start += BATCH_SIZE) {
      const batch = uris.slice(start, start + BATCH_SIZE)
      const missing = new Set(
        await database.getUnstoredBlueskyPostUris({ uris: batch })
      )
      for (const uri of batch) {
        if (missing.has(uri)) continue
        report(
          uri,
          (await database.isBlueskyRecordTombstoned({ uri }))
            ? 'tombstoned'
            : 'already stored'
        )
      }
      if (missing.size === 0) continue
      await pace()
      try {
        if (apply) {
          const outcomes = await materializeBlueskyPosts(database, [...missing])
          for (const [uri, outcome] of outcomes) {
            report(uri, OUTCOME_LINES[outcome])
          }
          continue
        }
        const returned = new Set(
          (await getPublicPosts([...missing])).flatMap((value) => {
            const post = parseBlueskyPostView(value)
            return post ? [post.uri] : []
          })
        )
        for (const uri of missing) {
          report(
            uri,
            returned.has(uri) ? 'would store' : OUTCOME_LINES.not_returned
          )
        }
      } catch (error) {
        // One failed AppView call costs its batch only; a later run asks again.
        log(`AppView error: ${error instanceof Error ? error.message : error}`)
        for (const uri of missing) report(uri, 'AppView error')
      }
    }
  }
  await repairBlueskyNativeTargets({ db, apply, report })
  log(
    `${apply ? 'Done' : 'Dry run, nothing written'}: ${
      Object.entries(summary)
        .map(([outcome, count]) => `${count} ${outcome}`)
        .join(', ') || 'no own Bluesky posts'
    }`
  )
  return summary
}

const BLUESKY_ACTOR_PREFIX = 'https://bsky.app/profile/'

type PairedCrosspost = {
  statusId: string
  actorId: string
  did: string | null
  copyId: string | null
}

// The posted cross-posts of `statusIds`, each with its stored copy, if any.
const getPairedCrossposts = async (db: Db, statusIds: string[]) => {
  const pairs = new Map<string, PairedCrosspost>()
  for (const chunk of chunkArray(
    [...new Set(statusIds)],
    getWhereInBatchSize(db)
  )) {
    await addPairedCrossposts(db, chunk, pairs)
  }
  return pairs
}

const addPairedCrossposts = async (
  db: Db,
  statusIds: string[],
  pairs: Map<string, PairedCrosspost>
) => {
  const rows = await db
    .selectFrom('bluesky_crossposts')
    .leftJoin(
      'bluesky_records',
      'bluesky_records.uri',
      'bluesky_crossposts.uri'
    )
    .leftJoin('statuses as copy', 'copy.id', 'bluesky_records.statusId')
    .select([
      'bluesky_crossposts.statusId',
      'bluesky_crossposts.actorId',
      'bluesky_crossposts.did',
      'copy.id as copyId'
    ])
    .where('bluesky_crossposts.statusId', 'in', statusIds)
    .where('bluesky_crossposts.state', '=', 'posted')
    .where('bluesky_crossposts.uri', 'is not', null)
    .execute()
  for (const row of rows) {
    pairs.set(row.statusId, {
      statusId: row.statusId,
      actorId: row.actorId,
      did: row.did ?? null,
      copyId: row.copyId ?? null
    })
  }
}

// Why `pair` does not prove the copy, or null when it does.
const unproven = (pair: PairedCrosspost) =>
  !pair.did
    ? 'the cross-post has no DID'
    : !pair.copyId
      ? 'the copy is not stored'
      : null

export const repairBlueskyNativeTargets = async ({
  db,
  apply,
  report
}: {
  db: Db
  apply: boolean
  report: (subject: string, outcome: string) => void
}) => {
  const done = apply ? 'repaired' : 'would repair'

  // Bluesky replies stored under a cross-posted fediverse post.
  const replies = await db
    .selectFrom('statuses')
    .innerJoin(
      'bluesky_crossposts',
      'bluesky_crossposts.statusId',
      'statuses.reply'
    )
    .select(['statuses.id', 'statuses.reply'])
    .where('statuses.network', '=', 'bluesky')
    .orderBy('statuses.id')
    .execute()
  const replyPairs = await getPairedCrossposts(
    db,
    replies.map((row) => row.reply ?? '')
  )
  for (const row of replies) {
    const pair = replyPairs.get(row.reply ?? '')
    if (!pair) continue
    const why = unproven(pair)
    if (why || !pair.copyId) {
      report(row.id, `left reply parent (${why})`)
      continue
    }
    if (apply) {
      await db
        .updateTable('statuses')
        .set({ reply: pair.copyId, replyHash: getHashFromString(pair.copyId) })
        .where('id', '=', row.id)
        .where('reply', '=', pair.statusId)
        .execute()
    }
    report(`${row.id} -> ${pair.copyId}`, `${done} reply parent`)
  }

  // Notifications from Bluesky accounts that name a fediverse post: a like
  // or repost on it, or a reply or quote grouped under it.
  const notifications = await db
    .selectFrom('notifications')
    .select(['id', 'actorId', 'type', 'sourceActorId', 'statusId', 'groupKey'])
    .where('sourceActorId', 'like', `${BLUESKY_ACTOR_PREFIX}%`)
    .where('type', 'in', ['like', 'reblog', 'reply', 'quote'])
    .orderBy('id')
    .execute()
  const subjectOf = (row: (typeof notifications)[number]) =>
    row.type === 'like' || row.type === 'reblog'
      ? (row.statusId ?? '')
      : (row.groupKey ?? '').startsWith(`${row.type}:`)
        ? (row.groupKey ?? '').slice(row.type.length + 1)
        : ''
  const notificationPairs = await getPairedCrossposts(
    db,
    notifications.map(subjectOf).filter(Boolean)
  )
  for (const row of notifications) {
    const pair = notificationPairs.get(subjectOf(row))
    if (!pair) continue
    const why =
      unproven(pair) ??
      (pair.actorId !== row.actorId ? 'not for the cross-post’s author' : null)
    if (why || !pair.copyId) {
      report(row.id, `left ${row.type} notification (${why})`)
      continue
    }
    const groupKey = `${row.type}:${pair.copyId}`
    const onPost = row.type === 'like' || row.type === 'reblog'
    if (onPost) {
      // The same like already recorded on the copy (a sync after the change,
      // before the repair): the row on the post is a duplicate of it.
      const twin = await db
        .selectFrom('notifications')
        .select('id')
        .where('actorId', '=', row.actorId)
        .where('type', '=', row.type)
        .where('sourceActorId', '=', row.sourceActorId)
        .where('statusId', '=', pair.copyId)
        .executeTakeFirst()
      if (twin) {
        if (apply) {
          await db
            .deleteFrom('notifications')
            .where('id', '=', row.id)
            .execute()
        }
        report(
          row.id,
          `${apply ? 'removed' : 'would remove'} duplicate ${row.type} notification (already on the copy)`
        )
        continue
      }
    }
    if (apply) {
      await db
        .updateTable('notifications')
        .set(onPost ? { statusId: pair.copyId, groupKey } : { groupKey })
        .where('id', '=', row.id)
        .execute()
    }
    report(`${row.id} -> ${pair.copyId}`, `${done} ${row.type} notification`)
  }
}

async function main() {
  const { apply } = parseArgs(process.argv.slice(2))
  const database = getDatabase()
  if (!database) {
    console.error('Database is not available')
    return 1
  }
  try {
    await reconcileBlueskyNativeCopies({ database, db: getKysely(), apply })
    return 0
  } finally {
    await database.destroy()
  }
}

if (process.argv[1]?.endsWith('reconcileBlueskyNativeCopies.ts')) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error('Could not reconcile the Bluesky native copies:', error)
      process.exit(1)
    })
}
