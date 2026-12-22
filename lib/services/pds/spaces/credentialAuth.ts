import {
  SpaceSignatureError,
  SpaceTokenError,
  parseSpaceToken,
  verifyCredentialSig,
  verifySpaceToken
} from '@atproto/space'
import { SpaceRef, isValidDid } from '@atproto/syntax'

import { isPdsSpacesAllowedDid } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import type { PdsXrpcHandlerContext } from '@/lib/services/pds/dispatch'
import { PdsError, PdsRepoNotFoundError } from '@/lib/services/pds/errors'
import {
  type PdsRateLimitBucket,
  checkPdsSyncRateLimit
} from '@/lib/services/pds/rateLimit'
import { assertPdsRepoAvailable } from '@/lib/services/pds/reads'
import { xrpcInternalErrorResponse } from '@/lib/services/pds/serviceProxy'
import {
  withXrpcRateLimitHeaders,
  xrpcErrorFromThrown,
  xrpcRateLimitExceededResponse
} from '@/lib/services/pds/xrpc'

import { resolvePdsSpaceSigningKey } from './didKeys'
import { PdsSpaceLookupLimitError } from './rememberedKeys'

// A sync service reads a space with a space credential: a short-lived JWT the
// space's authority signs (`Authorization: Atproto-Space-Credential`), bound
// to a key of the reader's (`cnf`), which signs the credential and the DID it
// is used at (`Atproto-Space-Audience`) in an RFC 9421 `Signature`. The checks
// and error names are the reference PDS's; a credential, signature or space
// URI is never logged.

const SCHEME = 'atproto-space-credential'

const authError = (message: string, code: string, cause?: unknown) =>
  new PdsError(message, code, 401, { cause })

/** Whether the request authenticates with a space credential. */
export const isPdsSpaceCredentialRequest = (req: Request): boolean =>
  req.headers.get('authorization')?.split(' ')[0].toLowerCase() === SCHEME

const readCredentialToken = (req: Request): string => {
  const parts = (req.headers.get('authorization') ?? '').split(' ')
  if (parts.length !== 2 || !parts[1]) {
    throw new PdsError('Malformed authorization header', 'InvalidToken')
  }
  return parts[1]
}

const parseCredential = (token: string) => {
  try {
    return parseSpaceToken('credential', token)
  } catch (error) {
    throw authError(
      error instanceof SpaceTokenError
        ? error.message
        : 'Invalid credential token',
      error instanceof SpaceTokenError ? error.code : 'BadJwt',
      error
    )
  }
}

const parseSubject = (sub: string): SpaceRef => {
  try {
    return SpaceRef.parse(sub)
  } catch (error) {
    throw authError(
      'space token subject is not a space URI',
      'BadJwtSub',
      error
    )
  }
}

/**
 * Refuses the request unless its space credential is good for `space` at
 * `audience` (the DID whose data is asked for: the repo's on a repo read, the
 * authority's on a space-host method). In this order:
 *
 * 1. what the request alone shows, for free: the credential's form, its issuer
 *    (`BadJwtIss` unless the space's authority), the audience header and the
 *    request signature by the credential's key (`BadSpaceSignature`), and that
 *    both are for this call (`BadSpaceAudience`, `400 InvalidCredential`);
 * 2. `assertHost`: that `audience` is served here, so a call about an account
 *    that is not (or may not use Spaces) never causes a lookup;
 * 3. the credential's lifetime (`JwtExpired`) and the authority's signature
 *    (`BadJwtSignature`), with its key read again once in case it changed;
 * 4. that the authority has not revoked it (`CredentialRevoked`).
 *
 * Each is a 401 unless said otherwise. The reference checks 3 and 4 before
 * comparing the audience and space, so a request wrong in several ways may be
 * refused with another of these names there.
 */
export const requirePdsSpaceCredential = async (
  database: Database,
  req: Request,
  {
    space,
    audience,
    assertHost
  }: {
    space: SpaceRef
    audience: string
    assertHost: () => Promise<void>
  }
): Promise<void> => {
  const token = readCredentialToken(req)
  const { payload } = parseCredential(token)
  const credentialSpace = parseSubject(payload.sub)
  if (payload.iss !== credentialSpace.spaceDid) {
    throw authError(
      'space credential issuer is not the space authority',
      'BadJwtIss'
    )
  }
  const credentialAudience = req.headers.get('atproto-space-audience') ?? ''
  if (!isValidDid(credentialAudience)) {
    throw authError(
      'missing or invalid space audience DID',
      'BadSpaceSignature'
    )
  }
  try {
    await verifyCredentialSig(Object.fromEntries(req.headers), payload.cnf.kid)
  } catch (error) {
    if (error instanceof SpaceSignatureError) {
      throw authError(error.message, error.code, error)
    }
    throw error
  }
  if (credentialAudience !== audience) {
    throw authError(
      'space audience does not match the request',
      'BadSpaceAudience'
    )
  }
  if (credentialSpace.toString() !== space.toString()) {
    throw new PdsError(
      'Credential is not scoped to this space',
      'InvalidCredential'
    )
  }

  await assertHost()

  try {
    await verifySpaceToken('credential', token, {
      getSigningKey: (iss, forceRefresh) =>
        resolvePdsSpaceSigningKey(database, req, iss, {
          about: audience,
          forceRefresh
        })
    })
  } catch (error) {
    if (error instanceof SpaceTokenError) {
      throw authError(error.message, error.code, error)
    }
    throw error
  }
  if (
    await database.isPdsSpaceCredentialRevoked({
      space: credentialSpace.toString(),
      jti: payload.jti
    })
  ) {
    throw authError('space credential has been revoked', 'CredentialRevoked')
  }
}

/**
 * Refuses the request unless its space credential reads `repo`'s copy of
 * `space`. The repo must be hosted on this domain, in `spaces.allowDids` and
 * active; one outside the list is `RepoNotFound`, as one that is not here.
 * Whether it holds the space is each method's to answer.
 */
export const requirePdsSpaceRepoCredential = (
  database: Database,
  { req, pdsDomain }: Pick<PdsXrpcHandlerContext, 'req' | 'pdsDomain'>,
  { space, repo }: { space: SpaceRef; repo: string }
): Promise<void> =>
  requirePdsSpaceCredential(database, req, {
    space,
    audience: repo,
    assertHost: async () => {
      if (!isPdsSpacesAllowedDid(pdsDomain, repo)) {
        throw new PdsRepoNotFoundError(repo)
      }
      await assertPdsRepoAvailable(database, {
        did: repo,
        domain: pdsDomain.domain
      })
    }
  })

const SYNC_BUCKETS: Record<string, PdsRateLimitBucket> = {
  'com.atproto.space.getRepo': 'getRepo',
  'com.atproto.space.getBlob': 'blob'
}

/**
 * Runs a Spaces method for a request with a space credential, which `run`
 * checks (`requirePdsSpaceCredential`), under the public sync reads' budget
 * per client address, spent first.
 */
export const withPdsSpaceCredential = async (
  { req, nsid, isHead }: PdsXrpcHandlerContext,
  run: (database: Database) => Promise<Response>
): Promise<Response> => {
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  try {
    const limit = await checkPdsSyncRateLimit(
      database,
      req,
      SYNC_BUCKETS[nsid] ?? 'sync'
    )
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        isHead,
        limit
      )
    }
    return withXrpcRateLimitHeaders(await run(database), limit)
  } catch (error) {
    return error instanceof PdsSpaceLookupLimitError
      ? error.toResponse(isHead)
      : xrpcErrorFromThrown(error, isHead)
  }
}
