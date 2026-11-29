#!/usr/bin/env -S node scripts/run.cjs
/**
 * Prints, as sorted JSON, every hosted Bluesky identity on the embedded PDS
 * (and every outside Bluesky link): whether it meets the ownership invariant
 * (or which check it fails), its repo head and identity, its row counts,
 * digests of its follows, interactions, cross-posts, Home rows and
 * notifications, and leftover merge rows and owned Bluesky actors. Read-only:
 * everything runs in one read-only transaction, so a write would fail rather
 * than land.
 *
 * Run it before and after the hosted Bluesky ownership migration and diff the
 * two outputs; docs/setup.md ("Upgrading hosted Bluesky accounts to
 * account-owned identities") lists the changes to expect.
 *
 * Usage:
 *   scripts/maintenance/hostedBlueskyIdentitySnapshot.ts > before.json
 */
import { loadEnvConfig } from '@next/env'

import { getDatabase, getKysely } from '@/lib/database'
import {
  formatHostedBlueskyIdentitySnapshot,
  readHostedBlueskyIdentitySnapshot
} from '@/lib/database/domains/blueskyAccount/identitySnapshot'

loadEnvConfig(process.cwd(), process.env.NODE_ENV === 'development')

async function main() {
  const database = getDatabase()
  if (!database) {
    console.error('Database is not available')
    return 1
  }
  try {
    const snapshot = await readHostedBlueskyIdentitySnapshot(getKysely())
    console.log(formatHostedBlueskyIdentitySnapshot(snapshot))
    return 0
  } finally {
    await database.destroy()
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error('Could not read the hosted Bluesky identities:', error)
    process.exit(1)
  })
