import { isValidDid, isValidHandle } from '@atproto/syntax'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { isAccountConfirmationPending } from '@/lib/services/guards/accountState'
import { SMALL_REQUEST_BODY_MAX_BYTES } from '@/lib/utils/boundedRequestBody'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import {
  normalizeAppPassword,
  verifyAppPassword,
  verifyAppPasswordForNoAccount
} from './appPasswords'
import {
  getPdsBearerToken,
  pdsAuthErrorResponse,
  requirePdsAccessAuth
} from './bearerAuth'
import type { PdsXrpcHandler } from './dispatch'
import {
  PdsAccountDeactivatedError,
  PdsAccountNotFoundError,
  PdsAuthenticationRequiredError,
  PdsInvalidTokenError
} from './errors'
import { isHostingAllowed } from './hostingPolicy'
import type { PdsSessionStatus } from './principal'
import {
  consumePdsLoginAccountLimit,
  consumePdsLoginBcryptBudget,
  consumePdsLoginClientLimit,
  recordPdsLoginFailure
} from './rateLimit'
import { INVALID_HANDLE, buildPdsDidDoc } from './reads'
import { readPdsRequestBody } from './serviceProxy'
import {
  type PdsSessionTokens,
  createPdsSession,
  deletePdsSession,
  refreshPdsSession,
  verifyPdsRefreshToken
} from './sessions'
import {
  type XrpcRateLimitStatus,
  pickTighterXrpcRateLimit,
  withXrpcRateLimitHeaders,
  xrpcErrorResponse,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from './xrpc'

// The `com.atproto.server.*` session methods the Bluesky apps sign in with:
// app passwords only (the site password is never a PDS password), handle or
// DID on this PDS domain only (never an email address).

const parseJsonBody = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return null
  }
}

const CreateSessionBody = z.object({
  identifier: z.string().trim().min(1).max(512),
  password: z.string().min(1).max(256),
  // Email sign-in codes do not apply: app passwords are the only factor.
  authFactorToken: z.string().max(256).optional(),
  // The official app always sends it, to reach its Takendown screen.
  allowTakendown: z.boolean().optional()
})

const internalError = (isHead = false) =>
  xrpcErrorResponse({
    error: 'InternalServerError',
    message: 'Internal Server Error',
    status: 500,
    isHead
  })

// The one answer for an unknown identifier, another domain's account and a
// wrong password; each costs one bcrypt (the database work differs).
const invalidCredentials = () =>
  xrpcErrorResponse({
    error: 'AuthenticationRequired',
    message: 'Invalid identifier or password',
    status: 401
  })

// DIDs keep their case; handles are case-insensitive and may carry an `@`.
const normalizeIdentifier = (identifier: string): string =>
  identifier.startsWith('did:')
    ? identifier
    : identifier.replace(/^@/, '').toLowerCase()

// The repo `identifier` names on this PDS domain, or null.
const findLoginRepo = async (
  database: Database,
  identifier: string,
  domain: string
): Promise<PdsRepo | null> => {
  if (isValidDid(identifier)) {
    const repo = await database.getPdsRepo({ did: identifier })
    return repo?.domain === domain ? repo : null
  }
  if (!isValidHandle(identifier)) return null
  return database.getPdsRepoByHandle({ handle: identifier, domain })
}

// What the official app reads after signing in: who the account is, its email,
// where its PDS lives (the DID document's service endpoint), and whether it is
// active (an inactive one gets `status`, which picks the app's screen for it).
const accountView = async (
  database: Database,
  repo: PdsRepo,
  status: PdsSessionStatus,
  { includeEmail = true }: { includeEmail?: boolean } = {}
) => {
  const validHandle =
    repo.handle && isValidHandle(repo.handle) ? repo.handle : undefined
  const actor = await database.getActorFromId({ id: repo.actorId })
  const account = actor?.account
  return {
    handle: validHandle ?? INVALID_HANDLE,
    did: repo.did,
    didDoc: buildPdsDidDoc(repo, validHandle),
    // Unconfirmed while the owner's account still waits on its confirmation
    // code (that account is answered as deactivated); the app cannot confirm
    // or change the email here (those methods answer 403). An OAuth session
    // sees it only with `transition:email`.
    ...(includeEmail && account?.email
      ? {
          email: account.email,
          emailConfirmed: !isAccountConfirmationPending(account)
        }
      : {}),
    active: status === 'active',
    ...(status === 'active' ? {} : { status })
  }
}

// A profile the hosting policy no longer allows, or one renamed off the repo's
// domain, keeps its account (it can turn it off or delete it in Settings) but
// may not sign apps in to it: the gate hosted management writes pass.
export const requireHostingStillAllowed = async (
  database: Database,
  repo: PdsRepo
): Promise<void> => {
  // The hosting profile decides (blueskyAccount/owner.ts): a merged Bluesky
  // owner's own domain is bsky.app.
  const actor = await database.getActorFromId({
    id: await database.getBlueskyHostingProfileId({ actorId: repo.actorId })
  })
  const actorDomain = actor ? normalizeServedDomainChoice(actor.domain) : null
  const allowed =
    actor &&
    actorDomain === repo.domain &&
    (await isHostingAllowed({
      database,
      accountId: actor.account?.id,
      email: actor.account?.email,
      actorUsernameAtDomain: `${actor.username}@${actorDomain}`,
      domain: repo.domain
    }))
  if (!allowed) throw new PdsAccountDeactivatedError(repo.did)
}

const sessionResponse = async (
  database: Database,
  tokens: PdsSessionTokens
): Promise<Response> => {
  const repo = await database.getPdsRepo({ did: tokens.did })
  if (!repo) throw new PdsInvalidTokenError()
  return xrpcJsonResponse({
    accessJwt: tokens.accessJwt,
    refreshJwt: tokens.refreshJwt,
    ...(await accountView(database, repo, tokens.status))
  })
}

const requireRefreshToken = (req: Request): string => {
  const token = getPdsBearerToken(req)
  if (!token) throw new PdsAuthenticationRequiredError()
  return token
}

/** `com.atproto.server.createSession`: sign in with an app password. */
export const handleCreateSession: PdsXrpcHandler = async ({
  req,
  pdsDomain
}) => {
  const database = getDatabase()
  if (!database) return internalError()
  let rateLimit: XrpcRateLimitStatus | undefined
  const respond = (response: Response) =>
    withXrpcRateLimitHeaders(response, rateLimit)

  try {
    // The client limits come first, before the body is even read.
    const client = await consumePdsLoginClientLimit(
      database,
      req,
      pdsDomain.domain
    )
    if (!client.allowed) {
      return xrpcRateLimitExceededResponse(
        client.retryAfterSeconds,
        false,
        client
      )
    }
    rateLimit = pickTighterXrpcRateLimit(rateLimit, client)

    const body = await readPdsRequestBody(req, SMALL_REQUEST_BODY_MAX_BYTES)
    if (!body) {
      return respond(
        xrpcErrorResponse({
          error: 'PayloadTooLarge',
          message: `Request body is larger than ${SMALL_REQUEST_BODY_MAX_BYTES} bytes`,
          status: 413
        })
      )
    }
    const parsed = CreateSessionBody.safeParse(parseJsonBody(body))
    if (!parsed.success) {
      return respond(
        xrpcErrorResponse({
          error: 'InvalidRequest',
          message: 'Send an identifier and a password.',
          status: 400
        })
      )
    }
    const identifier = normalizeIdentifier(parsed.data.identifier)

    // A database lookup, no bcrypt: the account limits count against the
    // account the identifier names, so its handle and DID share one budget.
    const repo = await findLoginRepo(database, identifier, pdsDomain.domain)
    const limitKey = {
      accountKey: repo?.did ?? identifier,
      clientKey: client.clientKey
    }
    const limit = await consumePdsLoginAccountLimit(database, limitKey)
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        false,
        limit
      )
    }
    rateLimit = pickTighterXrpcRateLimit(rateLimit, limit)
    // Only an attempt that will run bcrypt spends the domain's budget.
    if (normalizeAppPassword(parsed.data.password)) {
      const budget = await consumePdsLoginBcryptBudget(
        database,
        pdsDomain.domain
      )
      if (!budget.allowed) {
        return xrpcRateLimitExceededResponse(
          budget.retryAfterSeconds,
          false,
          budget
        )
      }
      rateLimit = pickTighterXrpcRateLimit(rateLimit, budget)
    }

    const appPassword = repo
      ? await verifyAppPassword({
          database,
          did: repo.did,
          password: parsed.data.password
        })
      : await verifyAppPasswordForNoAccount(parsed.data.password)
    if (!repo || !appPassword) {
      await recordPdsLoginFailure(database, limitKey)
      return respond(invalidCredentials())
    }

    // Only now, with the password verified, may the answer say the account
    // is blocked or turned off.
    try {
      await requireHostingStillAllowed(database, repo)
      return respond(
        await sessionResponse(
          database,
          await createPdsSession({
            database,
            domain: pdsDomain.domain,
            appPassword,
            allowTakendown: parsed.data.allowTakendown
          })
        )
      )
    } catch (error) {
      if (error instanceof PdsAccountNotFoundError)
        return respond(invalidCredentials())
      throw error
    }
  } catch (error) {
    return respond(pdsAuthErrorResponse(error))
  }
}

/** `com.atproto.server.refreshSession`: a new token pair, single use. */
export const handleRefreshSession: PdsXrpcHandler = async ({
  req,
  pdsDomain
}) => {
  const database = getDatabase()
  if (!database) return internalError()
  try {
    const tokens = await refreshPdsSession(database, requireRefreshToken(req), {
      domain: pdsDomain.domain
    })
    return await sessionResponse(database, tokens)
  } catch (error) {
    return pdsAuthErrorResponse(error)
  }
}

/** `com.atproto.server.getSession`: who the access token signs in as. */
export const handleGetSession: PdsXrpcHandler = async ({
  req,
  pdsDomain,
  isHead
}) => {
  const database = getDatabase()
  if (!database) return internalError(isHead)
  try {
    // The one method that answers an inactive account's status, not an error.
    // Any OAuth session may read it, an `atproto`-only one too.
    const session = await requirePdsAccessAuth(database, req, {
      domain: pdsDomain.domain,
      allowInactive: true,
      authorize: () => undefined
    })
    const repo = await database.getPdsRepo({ did: session.did })
    if (!repo) throw new PdsInvalidTokenError()
    const includeEmail =
      session.kind === 'app-password' ||
      Boolean(
        session.permissions?.allowsAccount({ attr: 'email', action: 'read' })
      )
    return xrpcJsonResponse(
      await accountView(database, repo, session.status, { includeEmail }),
      { isHead }
    )
  } catch (error) {
    return pdsAuthErrorResponse(error, isHead)
  }
}

/** `com.atproto.server.deleteSession`: sign the refresh token's session out. */
export const handleDeleteSession: PdsXrpcHandler = async ({
  req,
  pdsDomain
}) => {
  const database = getDatabase()
  if (!database) return internalError()
  try {
    const session = await verifyPdsRefreshToken(
      database,
      requireRefreshToken(req),
      { domain: pdsDomain.domain }
    )
    await deletePdsSession(database, session)
    return xrpcJsonResponse({})
  } catch (error) {
    return pdsAuthErrorResponse(error)
  }
}

/**
 * `listAppPasswords`, `revokeAppPassword` and `createAppPassword`: an app
 * password's session never manages app passwords, so a stolen one cannot mint
 * or revoke others. They live in the website's Settings.
 */
export const handleManageAppPasswords: PdsXrpcHandler = async ({
  pdsDomain,
  isHead
}) =>
  xrpcErrorResponse({
    error: 'Forbidden',
    message: `Manage app passwords in Settings › Other networks on ${pdsDomain.domain}.`,
    status: 403,
    isHead
  })
