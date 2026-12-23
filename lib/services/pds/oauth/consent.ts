import crypto from 'node:crypto'

import { isPdsSpacesAllowedOnDomain } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import { getHostedSessionPrincipal } from '@/lib/services/pds/principal'
import { consumeHostedBlueskyRateLimit } from '@/lib/services/pds/rateLimit'
import { requireHostingStillAllowed } from '@/lib/services/pds/sessionXrpc'
import type { Actor } from '@/lib/types/domain/actor'
import {
  currentOAuthApproval,
  mergeOAuthApproval,
  oauthScopesCover,
  splitOAuthScopes
} from '@/lib/utils/blueskyOAuthScopes'

import { resolvePdsOAuthClient } from './clientMetadata'
import { displayClientName } from './clientName'
import { PdsOAuthError } from './errors'
import { getPdsOAuthIssuer, isPdsOAuthEnabled } from './gate'
import { parsePdsOAuthRequestUri } from './par'
import {
  getPdsOAuthGrantedScope,
  getPdsOAuthSpaceAuthorities,
  withoutPdsSpacePermissions
} from './scopes'
import { resolvePdsSpaceAuthorityHandles } from './spaceAuthorities'
import { hashOAuthToken } from './token'

/** How long the consent code may be exchanged (60 seconds). */
const CONSENT_CODE_TTL_MS = 60_000

export type PdsOAuthConsentAccount = {
  did: string
  handle: string | null
  name: string
}

export type PdsOAuthConsentRequestView = {
  client: {
    name: string
    clientId: string
    host: string
    logoUri: string | null
    clientUri: string | null
  }
  scopes: string[]
  /**
   * What allowing grants: `scopes` with each permission set expanded, at PAR,
   * to the permissions it holds, which the screen describes.
   */
  grantedScopes: string[]
  /**
   * The lexicon titles of the space types `grantedScopes` names, by NSID, as
   * PAR read them. A type with no title is left out.
   */
  spaceTitles: Record<string, string>
  /**
   * The handles of the space authorities `grantedScopes` names, by DID. One
   * whose handle could not be checked is left out.
   */
  spaceAuthorities: Record<string, string>
  accounts: PdsOAuthConsentAccount[]
  autoApprove: boolean
}

const stringParameter = (
  parameters: Record<string, unknown>,
  key: string
): string | null =>
  typeof parameters[key] === 'string' ? (parameters[key] as string) : null

// The space types' titles PAR stored: string values only.
const spaceTitlesParameter = (
  parameters: Record<string, unknown>
): Record<string, string> => {
  const value = parameters.space_titles
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
}

// What the request grants: its PAR-expanded scope, without the `space:`
// permissions unless `spaces` (the account may use Spaces now). An approval
// recorded without them asks again once the account is allowed.
const grantedScopeFor = (
  request: { parameters: Record<string, unknown> },
  spaces: boolean
): string => {
  const granted = getPdsOAuthGrantedScope(request.parameters)
  return spaces ? granted : withoutPdsSpacePermissions(granted)
}

// A live, unanswered request, opened on the served domain it was made for, on
// a domain whose OAuth gate is on. A request that was already consented is
// refused: its code is the only way forward.
const loadRequest = async (
  database: Database,
  requestUri: string | null,
  servedDomain: string,
  now: number
) => {
  const id = requestUri ? parsePdsOAuthRequestUri(requestUri) : null
  if (!id) throw new PdsError('Invalid request_uri', 'InvalidRequest', 400)
  const request = await database.getPdsOAuthRequest({ id })
  if (
    !request ||
    request.expiresAt <= now ||
    request.domain.toLowerCase() !== servedDomain.toLowerCase()
  ) {
    throw new PdsError(
      'This sign-in request has expired.',
      'RequestExpired',
      404
    )
  }
  if (request.did) {
    throw new PdsError(
      'This sign-in request was already answered.',
      'RequestAnswered',
      409
    )
  }
  if (!(await isPdsOAuthEnabled(database, request.domain))) {
    throw new PdsError(
      'Signing in from Bluesky apps is off on this server.',
      'ClientSignInOff',
      403
    )
  }
  return request
}

// The signed-in account's profiles with an active hosted repo on `domain`,
// under the same hosting rules as app-password sign-in: the profile's domain
// matches the repo's, the hosting policy still allows it, and the account has
// not moved out. `login_hint` narrows the list when it names one of them.
const listAccounts = async (
  database: Database,
  actor: Actor,
  domain: string,
  loginHint: string | null
): Promise<PdsOAuthConsentAccount[]> => {
  const accountId = actor.account?.id
  if (!accountId) return []
  const profiles = await database.getActorsForAccount({ accountId })
  const accounts: PdsOAuthConsentAccount[] = []
  for (const profile of profiles) {
    const repo = await database.getPdsRepo({ actorId: profile.id })
    if (!repo || repo.domain !== domain) continue
    try {
      await requireHostingStillAllowed(database, repo)
      const { status } = await getHostedSessionPrincipal(database, {
        did: repo.did,
        domain
      })
      if (status !== 'active') continue
    } catch (error) {
      // An account answer leaves the profile out; anything else (a database
      // blip) is a server error, not an empty list.
      if (error instanceof PdsError) continue
      throw error
    }
    accounts.push({
      did: repo.did,
      handle: repo.handle,
      name: profile.name ?? profile.username
    })
  }
  if (!loginHint) return accounts
  const hint = loginHint.toLowerCase()
  const matched = accounts.filter(
    (account) =>
      account.did === loginHint || account.handle?.toLowerCase() === hint
  )
  return matched.length > 0 ? matched : accounts
}

// A client document that cannot be resolved is the app's fault, not the
// server's: answer a 4xx through the hosted route's mapping, not a 500.
const resolveClient = async (clientId: string) => {
  try {
    return await resolvePdsOAuthClient(clientId)
  } catch (error) {
    if (error instanceof PdsOAuthError) {
      throw new PdsError(
        'This app could not be verified.',
        'InvalidClient',
        400
      )
    }
    throw error
  }
}

// A public native client's id can be claimed by any local app, so it never
// skips the consent screen; nor does a request whose `prompt` (a space-separated
// list) asks for the screen, a fresh sign-in or an account choice. Every
// loopback client resolves as one (resolveLoopbackClient).
const PROMPTS_THAT_SHOW_THE_SCREEN = new Set([
  'consent',
  'login',
  'select_account'
])

const mayAutoApprove = (
  client: Awaited<ReturnType<typeof resolvePdsOAuthClient>>,
  prompt: string | null
): boolean => {
  if (
    client.metadata.application_type === 'native' &&
    client.metadata.token_endpoint_auth_method === 'none'
  ) {
    return false
  }
  return !splitOAuthScopes(prompt).some((value) =>
    PROMPTS_THAT_SHOW_THE_SCREEN.has(value)
  )
}

/**
 * What the consent page shows for a pushed authorization request: the client,
 * the scopes it asks for, the signed-in account's hosted accounts on the
 * request's PDS domain, and whether the client already holds every scope (so
 * the page may skip the screen).
 */
export const getPdsOAuthConsentRequest = async ({
  database,
  actor,
  requestUri,
  servedDomain,
  now = Date.now()
}: {
  database: Database
  actor: Actor
  requestUri: string | null
  /** The served domain the page was opened on (`headerHost`). */
  servedDomain: string
  now?: number
}): Promise<PdsOAuthConsentRequestView> => {
  const request = await loadRequest(database, requestUri, servedDomain, now)
  const client = await resolveClient(request.clientId)
  const scopes = splitOAuthScopes(stringParameter(request.parameters, 'scope'))
  const accounts = await listAccounts(
    database,
    actor,
    request.domain,
    stringParameter(request.parameters, 'login_hint')
  )
  // Space lines only when an account on the screen may use Spaces: Allow
  // grants them to that account alone (see submitPdsOAuthConsent).
  const grantedScopes = splitOAuthScopes(
    grantedScopeFor(
      request,
      accounts.some((account) =>
        isPdsSpacesAllowedOnDomain(request.domain, account.did)
      )
    )
  )
  const authorized =
    accounts.length === 1
      ? await database.getPdsOAuthAuthorizedClient({
          did: accounts[0].did,
          clientId: request.clientId
        })
      : null
  const autoApprove =
    Boolean(
      authorized &&
      oauthScopesCover(
        currentOAuthApproval(authorized.scope).join(' '),
        grantedScopes
      )
    ) && mayAutoApprove(client, stringParameter(request.parameters, 'prompt'))
  const host = new URL(request.clientId).hostname
  return {
    client: {
      name: displayClientName(client.metadata.client_name, host),
      clientId: request.clientId,
      host,
      logoUri: client.metadata.logo_uri ?? null,
      clientUri: client.metadata.client_uri ?? null
    },
    scopes,
    grantedScopes,
    spaceTitles: spaceTitlesParameter(request.parameters),
    // Nobody reads the lines of a request that skips the screen.
    spaceAuthorities:
      autoApprove || accounts.length === 0
        ? {}
        : await resolvePdsSpaceAuthorityHandles(database, {
            account: accounts[0].did,
            authorities: getPdsOAuthSpaceAuthorities(grantedScopes)
          }),
    accounts,
    autoApprove
  }
}

/**
 * Answers a consent request: on allow, issues the single-use code (60 s, only
 * its hash is stored) and records the client's scopes for the DID; on deny,
 * sends `access_denied` back. Answers the client's redirect URL with the code
 * or error, the state and the issuer.
 */
export const submitPdsOAuthConsent = async ({
  database,
  actor,
  requestUri,
  did,
  decision,
  servedDomain,
  now = Date.now()
}: {
  database: Database
  actor: Actor
  requestUri: string
  /** The account to sign in; a deny names none (there may be none here). */
  did: string | null
  decision: 'allow' | 'deny'
  /** The served domain the answer came from (`headerHost`). */
  servedDomain: string
  now?: number
}): Promise<{ redirect: string }> => {
  const request = await loadRequest(database, requestUri, servedDomain, now)
  const issuer = getPdsOAuthIssuer(request.domain)
  if (!issuer) {
    throw new PdsError(
      'Signing in from Bluesky apps is off on this server.',
      'ClientSignInOff',
      403
    )
  }
  const redirectUri = stringParameter(request.parameters, 'redirect_uri')
  const state = stringParameter(request.parameters, 'state')
  if (!redirectUri || !state) {
    throw new PdsError(
      'This sign-in request is incomplete.',
      'InvalidRequest',
      400
    )
  }

  const parameters = new URLSearchParams()
  if (decision === 'deny') {
    // A denied request is gone: it must not be approved later.
    await database.deletePdsOAuthRequest({ id: request.id })
    parameters.set('error', 'access_denied')
  } else {
    const accounts = await listAccounts(database, actor, request.domain, null)
    const owned = accounts.find((account) => account.did === did)
    if (!owned) {
      throw new PdsError(
        'That Bluesky account is not yours.',
        'AccountNotOwned',
        403
      )
    }
    await consumeHostedBlueskyRateLimit(database, actor.id, 'consent')
    const code = `${request.id}.${crypto.randomBytes(24).toString('base64url')}`
    // The approval holds the permissions granted, never a permission set's
    // name, so a set that grows later asks again.
    const scopes = splitOAuthScopes(
      grantedScopeFor(
        request,
        isPdsSpacesAllowedOnDomain(request.domain, owned.did)
      )
    )
    const existing = await database.getPdsOAuthAuthorizedClient({
      did: owned.did,
      clientId: request.clientId
    })
    // Record the grant first: if issuing the code then fails, the request is
    // still unanswered and can be retried.
    await database.upsertPdsOAuthAuthorizedClient({
      did: owned.did,
      clientId: request.clientId,
      scope: mergeOAuthApproval(existing?.scope, scopes)
    })
    const authorized = await database.authorizePdsOAuthRequest({
      id: request.id,
      did: owned.did,
      codeHash: hashOAuthToken(code),
      codeExpiresAt: now + CONSENT_CODE_TTL_MS
    })
    if (!authorized) {
      throw new PdsError(
        'This sign-in request was already answered.',
        'RequestAnswered',
        409
      )
    }
    parameters.set('code', code)
  }
  parameters.set('state', state)
  parameters.set('iss', issuer)

  const url = new URL(redirectUri)
  if (stringParameter(request.parameters, 'response_mode') === 'fragment') {
    url.hash = parameters.toString()
  } else {
    for (const [key, value] of parameters) url.searchParams.set(key, value)
  }
  return { redirect: url.toString() }
}
