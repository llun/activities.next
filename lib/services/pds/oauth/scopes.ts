import {
  IncludeScope,
  type LexiconPermissionSet,
  type RpcPermissionMatch,
  ScopePermissionsTransition,
  SpacePermission,
  isAtprotoOauthScope
} from '@atproto/oauth-scopes'

import { displayClientName } from './clientName'
import {
  type PdsSpaceType,
  resolvePdsPermissionSet,
  resolvePdsSpaceType
} from './permissionSets'

/** At most this many `include:` permission sets in one request. */
export const PDS_OAUTH_MAX_INCLUDES = 10

/**
 * What an OAuth session may do, from its granted scope (granular permissions,
 * with `include:` sets already expanded at PAR). The transition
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
 * Whether the domain serves atproto Spaces (its `spaces.enabled` flag). Off,
 * `space:` is refused at PAR and never granted.
 */
export type PdsOAuthSpacesOption = { spaces: boolean }

/**
 * Why a requested scope list can't be served, or null when it can: every
 * value must be one the atproto permission syntax fully reads, `space:` only
 * where the domain serves Spaces, and only a few permission sets may be
 * included.
 */
export const findUnsupportedPdsOAuthScope = (
  scopes: string[],
  { spaces }: PdsOAuthSpacesOption = { spaces: false }
): string | null => {
  for (const value of scopes) {
    if (!isAtprotoOauthScope(value)) return `Unknown scope ${value}`
    if (!spaces && value.startsWith('space:')) {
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

/** What PAR grants for a requested scope. */
export type PdsOAuthGrant = {
  /** The permissions, space-separated (see `buildPdsOAuthGrant`). */
  scope: string
  /**
   * Each granted space type's lexicon title, by NSID, cleaned for display,
   * for the sign-in screen. A type whose title could not be read is left
   * out, and the screen shows its NSID alone.
   */
  spaceTitles: Record<string, string>
}

/** The `space:` permissions of a list of scope values, parsed. */
const getSpacePermissions = (values: string[]): SpacePermission[] =>
  values.flatMap((value) => SpacePermission.fromString(value) ?? [])

/**
 * Each named space type's declaration, by NSID. A bare `space:<type>` takes
 * its collections from it, so that one must load (`PdsSpaceTypeError`
 * otherwise); for a permission that names its collections the declaration
 * gives only the title, and a failure leaves it out.
 */
const resolveSpaceTypes = async (
  permissions: SpacePermission[]
): Promise<Map<string, PdsSpaceType>> => {
  const required = new Set<string>()
  const optional = new Set<string>()
  for (const permission of permissions) {
    if (permission.spaceType === '*') continue
    if (permission.hasCollections) optional.add(permission.spaceType)
    else required.add(permission.spaceType)
  }
  for (const nsid of required) optional.delete(nsid)
  const entries = await Promise.all([
    ...[...required].map(
      async (nsid) => [nsid, await resolvePdsSpaceType(nsid)] as const
    ),
    ...[...optional].map(async (nsid) => {
      const type = await resolvePdsSpaceType(nsid).catch(() => null)
      return type ? ([nsid, type] as const) : null
    })
  ])
  return new Map(entries.filter((entry) => entry !== null))
}

// A bare `space:<type>` with the collections its type declares, as the
// reference provider's `expandSpaceCollections`. A type that declares none
// stays bare: it grants reads and management, and no record writes.
const expandSpaceCollections = (
  value: string,
  types: Map<string, PdsSpaceType>
): string => {
  const permission = SpacePermission.fromString(value)
  if (!permission || permission.spaceType === '*' || permission.hasCollections)
    return value
  const collections = types.get(permission.spaceType)?.collections ?? []
  return permission.withDefaultCollections(collections).toString()
}

/**
 * What a session is granted for a requested scope: every `include:` replaced
 * by the permissions its set holds (only those under the set's own NSID
 * authority, as `IncludeScope` allows), and, where the domain serves Spaces,
 * every bare `space:<type>` given the collections its type's lexicon declares
 * (with the types' titles for the screen); elsewhere no `space:` permission.
 * `authority=self` stays as it is: the code exchange resolves it
 * (`resolvePdsOAuthTokenScope`). Throws `PdsLexiconError`.
 */
export const buildPdsOAuthGrant = async (
  scope: string,
  { spaces }: PdsOAuthSpacesOption = { spaces: false }
): Promise<PdsOAuthGrant> => {
  const values = scope.split(' ').filter(Boolean)
  const sets = await resolveIncludedPermissionSets(values)
  const granted = values.flatMap((value) => {
    const include = IncludeScope.fromString(value)
    if (!include) return [value]
    const set = sets.get(include.nsid)
    return set ? include.toScopes(set) : []
  })
  if (!spaces) {
    return {
      scope: [
        ...new Set(granted.filter((value) => !value.startsWith('space:')))
      ].join(' '),
      spaceTitles: {}
    }
  }
  const types = await resolveSpaceTypes(getSpacePermissions(granted))
  const spaceTitles: Record<string, string> = {}
  for (const [nsid, type] of types) {
    const title = displayClientName(type.title, '')
    if (title) spaceTitles[nsid] = title
  }
  return {
    scope: [
      ...new Set(granted.map((value) => expandSpaceCollections(value, types)))
    ].join(' '),
    spaceTitles
  }
}

/** `buildPdsOAuthGrant`'s scope alone. Throws `PdsLexiconError`. */
export const buildPdsOAuthTokenScope = async (
  scope: string,
  options?: PdsOAuthSpacesOption
): Promise<string> => (await buildPdsOAuthGrant(scope, options)).scope

/**
 * The scope an access token carries for `did`: every `space:` permission
 * with `authority=self` resolved to the DID, or, where the account may not
 * use Spaces (the domain's switch off, or the DID not in `allowDids`), no
 * `space:` permission at all. The XRPC calls check the switch and the DID
 * again on every request.
 */
export const resolvePdsOAuthTokenScope = (
  scope: string,
  { did, spaces }: { did: string; spaces: boolean }
): string => {
  const values = scope.split(' ').filter(Boolean)
  return [
    ...new Set(
      values.flatMap((value) => {
        if (!value.startsWith('space:')) return [value]
        if (!spaces) return []
        const permission = SpacePermission.fromString(value)
        // A value PAR accepted always parses; drop anything that doesn't.
        if (!permission) return []
        return [
          permission
            .withResolvedAuthority(did as `did:${string}:${string}`)
            .toString()
        ]
      })
    )
  ].join(' ')
}
