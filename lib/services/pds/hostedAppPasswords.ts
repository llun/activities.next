import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import type {
  HostedBlueskyAppPassword,
  HostedBlueskyCreatedAppPassword
} from '@/lib/utils/blueskyHosted'

import { requireRepoDomainContext } from './accounts'
import {
  createAppPassword,
  listAppPasswords,
  revokeAppPassword
} from './appPasswords'
import {
  PdsError,
  PdsHostedAccountInactiveError,
  PdsHostedAccountNotFoundError
} from './errors'
import { getHostedPdsUrl } from './host'
import { isPdsClientSignInEnabled } from './hostingPolicy'
import { requireActiveHostedPrincipal } from './principal'

// Settings › Other networks › App passwords: the profile's own hosted repo,
// never a DID the request names.

const getLiveRepo = async (
  database: Database,
  actor: Actor
): Promise<PdsRepo | null> => {
  const repo = await database.getPdsRepo({ actorId: actor.id })
  return repo && repo.status !== 'deleted' ? repo : null
}

/** The profile's app passwords, newest first; none without a hosted account. */
export const listHostedAppPasswords = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<{ appPasswords: HostedBlueskyAppPassword[] }> => {
  const repo = await getLiveRepo(database, actor)
  if (!repo) return { appPasswords: [] }
  const rows = await listAppPasswords({ database, did: repo.did })
  return {
    appPasswords: rows.map(({ name, privileged, createdAt, lastUsedAt }) => ({
      name,
      privileged,
      createdAt,
      lastUsedAt
    }))
  }
}

/**
 * Creates an app password for the profile's hosted account while the account
 * is on, the hosting policy still allows the profile, and its domain's "Sign
 * in from Bluesky apps" switch is on. The caller
 * has already confirmed it is the owner (current password or a recent
 * sign-in). The plaintext is in the answer only.
 */
export const createHostedAppPassword = async ({
  database,
  actor,
  name,
  privileged
}: {
  database: Database
  actor: Actor
  name: string
  privileged: boolean
}): Promise<HostedBlueskyCreatedAppPassword> => {
  const repo = await getLiveRepo(database, actor)
  if (!repo) throw new PdsHostedAccountNotFoundError()
  // The gate every hosted management write passes: the hosting policy still
  // allows the profile, and it has not been renamed off the repo's domain.
  await requireRepoDomainContext(database, actor, repo)
  if (!(await isPdsClientSignInEnabled(database, repo.domain))) {
    throw new PdsError(
      'Signing in from Bluesky apps is off on this server.',
      'ClientSignInOff',
      403
    )
  }
  try {
    await requireActiveHostedPrincipal(database, {
      did: repo.did,
      domain: repo.domain
    })
  } catch {
    throw new PdsHostedAccountInactiveError(
      'Turn the Bluesky account on before creating an app password.'
    )
  }
  const pdsUrl = getHostedPdsUrl(repo)
  if (!pdsUrl || !repo.handle) {
    throw new PdsHostedAccountInactiveError(
      'This Bluesky account has no handle on this server yet.'
    )
  }
  const created = await createAppPassword({
    database,
    did: repo.did,
    name,
    privileged
  })
  return { ...created, pdsUrl, handle: repo.handle }
}

/** Revokes the named app password and signs out every app it signed in. */
export const revokeHostedAppPassword = async ({
  database,
  actor,
  name
}: {
  database: Database
  actor: Actor
  name: string
}): Promise<{ appPasswords: HostedBlueskyAppPassword[] }> => {
  const repo = await getLiveRepo(database, actor)
  if (repo) await revokeAppPassword({ database, did: repo.did, name })
  return listHostedAppPasswords({ database, actor })
}
