import { cookies } from 'next/headers'
import { cache } from 'react'

import { Database } from '@/lib/database/types'
import { isEmailAllowedForAccount } from '@/lib/services/domains/signUpDomain'
import { isAccountApprovalPending } from '@/lib/services/guards/accountState'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import type { Account } from '@/lib/types/domain/account'
import { isEmailAllowed } from '@/lib/utils/normalizeEmail'
import {
  isUsableAccountActor,
  selectAccountActor
} from '@/lib/utils/selectAccountActor'

export interface AuthSession {
  user: { email: string }
}

const getActorIdFromCookie = async (): Promise<string | undefined> => {
  try {
    const cookieStore = await cookies()
    return cookieStore.get('activities.actor-id')?.value
  } catch {
    // cookies() may throw if called outside of a request context
    return undefined
  }
}

// The account behind a session, whether or not it is approved.
const getAccountBeforeApproval = async (
  database: Database,
  session: AuthSession | null
) => {
  if (!session?.user?.email) return null

  const settings = await getResolvedServerSettings(database)
  const email = session.user.email
  if (isEmailAllowed(settings.registrations.allowEmails, email)) {
    return database.getAccountFromEmail({ email })
  }

  // Not on the server's list: still allowed when a domain one of the
  // account's profiles lives on allows the address (Admin › Served domains).
  const account = await database.getAccountFromEmail({ email })
  if (!account) return null
  return (await isEmailAllowedForAccount(database, email, account.id))
    ? account
    : null
}

/**
 * Resolves the account behind a session, enforcing the email allowlist gate.
 * Returns `null` when there is no signed-in email, the email is not allowed,
 * no matching account exists, or the account still has to pay for its plan
 * (it signs in only to do that, see `getPayingActorFromSession`). Shared by
 * actor and admin resolution.
 */
export const getAccountFromSession = async (
  database: Database,
  session: AuthSession | null
) => {
  const account = await getAccountBeforeApproval(database, session)
  return account && !isAccountApprovalPending(account) ? account : null
}

const selectSessionActor = async (database: Database, account: Account) => {
  const actors = await database.getActorsForAccount({ accountId: account.id })

  // 1. Check actor selection cookie. A suspended actor is skipped for the
  // same reason a deleting one is: the session must not keep acting as an
  // identity every guarded route refuses while another actor is usable.
  const actorIdFromCookie = await getActorIdFromCookie()
  if (actorIdFromCookie) {
    const cookieActor = actors.find(
      (a) => a.id === actorIdFromCookie && isUsableAccountActor(a)
    )
    if (cookieActor) return cookieActor
  }

  // 2. Default actor when set and usable, else the first actor without
  // pending deletion. Shared with OAuth token issuance
  // (`resolveConsentReferenceId`) so a bearer token and a browser session
  // resolve the same actor for an account.
  return selectAccountActor(actors, account.defaultActorId)
}

// Wrapped in React `cache()` so resolving the viewer is deduplicated within a
// request: the `(timeline)` layout, the public sub-layouts (`[actor]`, `tags`)
// and the page itself all resolve the actor per render. Keyed on (database,
// session); both are stable per request (the singleton database and the cached
// `getServerAuthSession` result), so the account/actor queries run once.
export const getActorFromSession = cache(
  async (database: Database, session: AuthSession | null) => {
    const account = await getAccountFromSession(database, session)
    return account ? selectSessionActor(database, account) : null
  }
)

/**
 * `getActorFromSession`, but an account that still has to pay for its plan
 * resolves too. Only for what it needs to pay: the billing routes and page.
 */
export const getPayingActorFromSession = cache(
  async (database: Database, session: AuthSession | null) => {
    const account = await getAccountBeforeApproval(database, session)
    return account ? selectSessionActor(database, account) : null
  }
)
