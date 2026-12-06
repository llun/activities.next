import {
  IncludeScope,
  type LexiconPermissionSet,
  type RpcPermissionMatch,
  ScopePermissionsTransition,
  isAtprotoOauthScope
} from '@atproto/oauth-scopes'

import { resolvePdsPermissionSet } from './permissionSets'

/** At most this many `include:` permission sets in one request. */
export const PDS_OAUTH_MAX_INCLUDES = 10

/**
 * What an OAuth session may do, from its granted scope (granular permissions,
 * with `include:` sets already expanded at the code exchange). The transition
 * scopes keep their meaning; `transition:chat.bsky` reaches direct messages
 * only together with `transition:generic`, as it always has here.
 */
export class PdsScopePermissions extends ScopePermissionsTransition {
  allowsRpc(options: RpcPermissionMatch): boolean {
    // Without generic access only an explicit rpc: permission reaches chat.
    if (!this.hasTransitionGeneric && options.lxm.startsWith('chat.bsky.')) {
      return this.scopes.matches('rpc', options)
    }
    return super.allowsRpc(options)
  }
}

/**
 * Why a requested scope list can't be served, or null when it can: every
 * value must be one the atproto permission syntax fully reads, `space:` is
 * not served here, and only a few permission sets may be included.
 */
export const findUnsupportedPdsOAuthScope = (
  scopes: string[]
): string | null => {
  for (const value of scopes) {
    if (!isAtprotoOauthScope(value)) return `Unknown scope ${value}`
    if (value.startsWith('space:')) {
      return 'Permissioned spaces are not supported'
    }
  }
  const includes = scopes.filter((value) => value.startsWith('include:'))
  if (includes.length > PDS_OAUTH_MAX_INCLUDES) {
    return `At most ${PDS_OAUTH_MAX_INCLUDES} permission sets may be included`
  }
  return null
}

/** The `include:` scopes of a list, parsed. */
const getIncludeScopes = (scopes: string[]): IncludeScope[] =>
  scopes.flatMap((value) => IncludeScope.fromString(value) ?? [])

/** Each included permission set, by NSID. Throws `PdsPermissionSetError`. */
const resolveIncludedPermissionSets = async (
  scopes: string[]
): Promise<Map<string, LexiconPermissionSet>> => {
  const nsids = [...new Set(getIncludeScopes(scopes).map((s) => s.nsid))]
  const sets = await Promise.all(
    nsids.map((nsid) => resolvePdsPermissionSet(nsid))
  )
  return new Map(nsids.map((nsid, index) => [nsid, sets[index]]))
}

/**
 * The scope a request grants: PAR expands it once (`granted_scope`), so the
 * screen, the approval and the session all hold the same permissions however
 * a permission set changes later. A request from before that holds no
 * permission set, so its own scope is the grant.
 */
export const getPdsOAuthGrantedScope = (
  parameters: Record<string, unknown>
): string => {
  const { granted_scope: granted, scope } = parameters
  if (typeof granted === 'string') return granted
  return typeof scope === 'string' ? scope : 'atproto'
}

/**
 * The scope a session is granted for a requested scope: every `include:`
 * replaced by the permissions its set holds (only those under the set's own
 * NSID authority, as `IncludeScope` allows) and no `space:` permission, since
 * spaces are not served. Throws `PdsPermissionSetError`.
 */
export const buildPdsOAuthTokenScope = async (
  scope: string
): Promise<string> => {
  const values = scope.split(' ').filter(Boolean)
  const sets = await resolveIncludedPermissionSets(values)
  const granted = values.flatMap((value) => {
    const include = IncludeScope.fromString(value)
    if (!include) return [value]
    const set = sets.get(include.nsid)
    return set ? include.toScopes(set) : []
  })
  return [
    ...new Set(granted.filter((value) => !value.startsWith('space:')))
  ].join(' ')
}
