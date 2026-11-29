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
 * Usage:
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts           # dry run
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts --apply   # write
 */
import { loadEnvConfig } from '@next/env'

import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import {
  listOwnBlueskyPostUris,
  materializeBlueskyPosts
} from '@/lib/services/bluesky/nativeCopies'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import { parseBlueskyPostView } from '@/lib/services/bluesky/records'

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
  apply,
  log = console.log,
  pauseMs = PAUSE_MS
}: {
  database: Database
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
  log(
    `${apply ? 'Done' : 'Dry run, nothing written'}: ${
      Object.entries(summary)
        .map(([outcome, count]) => `${count} ${outcome}`)
        .join(', ') || 'no own Bluesky posts'
    }`
  )
  return summary
}

async function main() {
  const { apply } = parseArgs(process.argv.slice(2))
  const database = getDatabase()
  if (!database) {
    console.error('Database is not available')
    return 1
  }
  try {
    await reconcileBlueskyNativeCopies({ database, apply })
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
