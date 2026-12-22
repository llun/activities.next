import type {
  SpacePermissionMatchOperation,
  SpaceTarget
} from '@atproto/oauth-scopes'
import { SpaceRef } from '@atproto/syntax'

import { isPdsSpacesAllowedDid } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import {
  type PdsAccessPrincipal,
  assertPdsPermission,
  pdsAuthErrorResponse,
  pdsXrpcErrorResponse,
  requirePdsAccessAuth
} from '@/lib/services/pds/bearerAuth'
import type { PdsXrpcHandlerContext } from '@/lib/services/pds/dispatch'
import {
  PdsInsufficientScopeError,
  PdsInvalidTokenError
} from '@/lib/services/pds/errors'
import { refusePdsWriteWhileMoving } from '@/lib/services/pds/moveGuard'
import { requireActiveHostedPrincipal } from '@/lib/services/pds/principal'
import { xrpcInternalErrorResponse } from '@/lib/services/pds/serviceProxy'

/**
 * What a Spaces call does with the account's data: `read` its own spaces
 * (allowed while the account is turned off or taken down, so it can still
 * export them), `delegate` its access to a space (only while active) or
 * `write` its own (only while active and not moving out).
 */
export type PdsSpaceAccess = 'read' | 'delegate' | 'write'

/**
 * The session a Spaces method runs for, checked in this order:
 *
 * 1. a live session (`requirePdsAccessAuth`; a read allows an inactive
 *    account);
 * 2. an OAuth session: an app password is `400 InvalidToken` "Bad token
 *    scope", the reference PDS's answer (there is no full-password session
 *    here to allow);
 * 3. an account the domain's `spaces.allowDids` lists, else
 *    `403 InsufficientScope`;
 * 4. for a write or a delegation, an active hosted account, and for a write
 *    one that is not moving out.
 *
 * The `space:` permission for the call is the handler's to check, with
 * `assertPdsSpacePermission`, once it knows the space and the operation.
 */
export const requireSpaceSession = async (
  database: Database,
  { req, pdsDomain }: Pick<PdsXrpcHandlerContext, 'req' | 'pdsDomain'>,
  access: PdsSpaceAccess
): Promise<PdsAccessPrincipal> => {
  const session = await requirePdsAccessAuth(database, req, {
    domain: pdsDomain.domain,
    allowInactive: access === 'read',
    authorize: 'in-handler'
  })
  if (session.kind !== 'oauth') {
    throw new PdsInvalidTokenError('Bad token scope')
  }
  if (!isPdsSpacesAllowedDid(pdsDomain, session.did)) {
    throw new PdsInsufficientScopeError(
      'Spaces are not enabled for this account'
    )
  }
  if (access !== 'read') {
    await requireActiveHostedPrincipal(database, {
      did: session.did,
      domain: pdsDomain.domain
    })
  }
  if (access === 'write') {
    await refusePdsWriteWhileMoving(database, session.did)
  }
  return session
}

// The authority a target names: a space ref's DID, or a match reference's
// `authority` (which may be a wildcard).
const targetAuthority = (target: SpaceTarget): string => {
  if (typeof target === 'string') return SpaceRef.parse(target).spaceDid
  return 'authority' in target && target.authority !== undefined
    ? target.authority
    : (target as { spaceDid: string }).spaceDid
}

/**
 * Refuses the call unless this is an OAuth session whose `space:` permissions
 * cover `operation` on `target`, whoever's space it is (`InsufficientScope`,
 * with the DPoP headers). `transition:generic` grants no space access.
 */
export const assertPdsOAuthSpacePermission = (
  session: Pick<PdsAccessPrincipal, 'kind' | 'permissions'>,
  target: SpaceTarget,
  operation: SpacePermissionMatchOperation
): void => {
  // requireSpaceSession lets only OAuth sessions through; refuse anything
  // else here too rather than let assertPdsPermission pass it.
  if (session.kind !== 'oauth') {
    throw new PdsInvalidTokenError('Bad token scope')
  }
  assertPdsPermission(session, (permissions) =>
    permissions.assertSpace(target, operation)
  )
}

/**
 * Refuses the call unless `target` is one of the session's own spaces (only
 * those are served: another authority, or a wildcard one, is
 * `InsufficientScope`) and the session's `space:` permissions cover
 * `operation` on it (`assertPdsOAuthSpacePermission`).
 */
export const assertPdsSpacePermission = (
  session: Pick<PdsAccessPrincipal, 'kind' | 'permissions' | 'did'>,
  target: SpaceTarget,
  operation: SpacePermissionMatchOperation
): void => {
  if (targetAuthority(target) !== session.did) {
    throw new PdsInsufficientScopeError('Only your own spaces are served here')
  }
  assertPdsOAuthSpacePermission(session, target, operation)
}

/**
 * Runs a Spaces method for the request's session (`requireSpaceSession`): no
 * database is a 500, a session or account failure the app's error (with the
 * DPoP headers), anything `run` throws the XRPC error it maps to.
 */
export const withSpaceSession = async (
  context: PdsXrpcHandlerContext,
  access: PdsSpaceAccess,
  run: (database: Database, session: PdsAccessPrincipal) => Promise<Response>
): Promise<Response> => {
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(context.isHead)
  let session: PdsAccessPrincipal
  try {
    session = await requireSpaceSession(database, context, access)
  } catch (error) {
    return pdsAuthErrorResponse(error, context.isHead)
  }
  try {
    return await run(database, session)
  } catch (error) {
    return pdsXrpcErrorResponse(error, context.isHead)
  }
}
