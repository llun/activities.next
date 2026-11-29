#!/usr/bin/env -S node scripts/run.cjs
/**
 * Stores the native Bluesky copy of every own Bluesky post this server should
 * hold: every post record of each repo hosted here, and every posted
 * cross-post of each outside (OAuth / app password) link, to the DID it holds
 * now. Each Home sync already stores the newest 50; this fills the history,
 * once. Posts are read from Bluesky's public AppView, 25 per call, and stored
 * the way the Home sync stores them. Idempotent: a stored or tombstoned post
 * is left alone, so a second run changes nothing.
 *
 * Prints one line per post: `stored`, `would store` (dry run), `not returned
 * by the AppView` (not indexed yet, or deleted there), `not stored` (an id too
 * long, a failure), `already stored` or `tombstoned` (its local copy was
 * removed with its fediverse post and stays removed).
 *
 * Usage:
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts           # dry run
 *   scripts/maintenance/reconcileBlueskyNativeCopies.ts --apply   # write
 */
import { loadEnvConfig } from '@next/env'

import { getDatabase, getKysely } from '@/lib/database'
import type { BlueskyAuthType } from '@/lib/database/domains/blueskyAccount/types'
import type { Db } from '@/lib/database/kysely'
import type { Database } from '@/lib/database/types'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import {
  listOwnBlueskyPostUris,
  materializeBlueskyPosts
} from '@/lib/services/bluesky/nativeCopies'
import { parseBlueskyPostView } from '@/lib/services/bluesky/records'

loadEnvConfig(process.cwd(), process.env.NODE_ENV === 'development')

// One AppView call's worth: lines come out as the run goes.
const BATCH_SIZE = 25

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
  log = console.log
}: {
  database: Database
  db: Db
  apply: boolean
  log?: (line: string) => void
}): Promise<ReconcileSummary> => {
  const summary: ReconcileSummary = {}
  const report = (uri: string, outcome: string) => {
    summary[outcome] = (summary[outcome] ?? 0) + 1
    log(`${outcome}: ${uri}`)
  }
  const accounts = await db
    .selectFrom('bluesky_accounts')
    .select(['actorId', 'did', 'authType'])
    .orderBy('did')
    .execute()
  for (const row of accounts) {
    const account = { did: row.did, authType: row.authType as BlueskyAuthType }
    log(`# ${account.did} (${account.authType})`)
    const uris = await listOwnBlueskyPostUris(database, {
      actorId: row.actorId,
      account
    })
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
