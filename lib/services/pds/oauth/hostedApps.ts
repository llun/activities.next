import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import type { HostedBlueskyOAuthApp } from '@/lib/utils/blueskyHosted'

import { resolvePdsOAuthClient } from './clientMetadata'
import { displayClientName } from './clientName'

// Settings › Other networks › Signed-in apps: the profile's own hosted repo,
// never a DID the request names (the same rule as app passwords).

const getLiveRepoDid = async (
  database: Database,
  actor: Actor
): Promise<string | null> => {
  const repo = await database.getPdsRepo({ actorId: actor.id })
  return repo && repo.status !== 'deleted' ? repo.did : null
}

// A client whose metadata did not resolve is not fetched again for a while, so
// reloading the page cannot turn into a stream of outbound requests.
const FAILED_RESOLVE_TTL_MS = 5 * 60_000
const FAILED_RESOLVE_MAX = 500
const failedResolves = new Map<string, number>()

/** Test helper: forget the clients that failed to resolve. */
export const resetHostedOAuthAppsForTests = (): void => {
  failedResolves.clear()
}

// Only the newest approvals are fetched for a name; older ones show their
// address, so one page load makes a bounded number of outbound requests.
const NAMED_APPS_MAX = 50

const addressOnly = (clientId: string) => {
  const host = new URL(clientId).hostname
  return { name: host, host }
}

// The app's own name when its metadata still resolves; its address otherwise.
// The metadata is the app's claim, so the address is always shown beside it.
const describeApp = async (
  clientId: string
): Promise<{ name: string; host: string }> => {
  const host = new URL(clientId).hostname
  const failedUntil = failedResolves.get(clientId)
  if (failedUntil && failedUntil > Date.now()) return addressOnly(clientId)
  try {
    const client = await resolvePdsOAuthClient(clientId)
    failedResolves.delete(clientId)
    return { name: displayClientName(client.metadata.client_name, host), host }
  } catch {
    if (failedResolves.size >= FAILED_RESOLVE_MAX) {
      const oldest = failedResolves.keys().next().value
      if (oldest !== undefined) failedResolves.delete(oldest)
    }
    failedResolves.set(clientId, Date.now() + FAILED_RESOLVE_TTL_MS)
    return { name: host, host }
  }
}

/** The apps the profile's hosted account approved, newest approval first. */
export const listHostedOAuthApps = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<{ apps: HostedBlueskyOAuthApp[] }> => {
  const did = await getLiveRepoDid(database, actor)
  if (!did) return { apps: [] }
  const rows = await database.listPdsOAuthAuthorizedClients({ did })
  const apps = await Promise.all(
    rows.map(async (row, index) => ({
      clientId: row.clientId,
      ...(index < NAMED_APPS_MAX
        ? await describeApp(row.clientId)
        : addressOnly(row.clientId)),
      allowedAt: row.createdAt
    }))
  )
  return { apps }
}

/**
 * Signs an app out of the profile's hosted account on every device: its
 * sessions end at once and its approval is forgotten, so it asks again. The
 * page drops the row itself; nothing is fetched again.
 */
export const signOutHostedOAuthApp = async ({
  database,
  actor,
  clientId
}: {
  database: Database
  actor: Actor
  clientId: string
}): Promise<Record<string, never>> => {
  const did = await getLiveRepoDid(database, actor)
  if (did) await database.deletePdsOAuthAuthorizedClient({ did, clientId })
  return {}
}
