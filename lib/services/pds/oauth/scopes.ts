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

/** At most this many space types in one request, each a lexicon lookup. */
export const PDS_OAUTH_MAX_SPACE_TYPES = 10

/** The longest granted scope: every access token carries it. */
export const PDS_OAUTH_MAX_GRANTED_SCOPE_LENGTH = 4096

/** A requested scope this server will not grant (`invalid_scope` at PAR). */
export class PdsUnsupportedScopeError extends Error {}

/**
 * Whether a scope value is a space permission in any spelling: the library
 * also reads the query form `space?spaceType=…`, so a prefix test on
 * `space:` misses some. A value whose resource is `space` but that does not
 * parse counts too, so it is never let through as something else.
 */
export const isPdsSpacePermission = (value: string): boolean =>
  SpacePermission.fromString(value) !== null ||
  value.split(/[:?#]/, 1)[0] === 'space'

/** The `space:` permissions of a list of scope values, parsed. */
const getSpacePermissions = (values: string[]): SpacePermission[] =>
  values.flatMap((value) => SpacePermission.fromString(value) ?? [])

// Why a list of `space:` permissions can't be granted, or null: only the
// account's own spaces are served (`authority` absent, which means `self`;
// never `*` or another DID), and only a few types, each one a lexicon
// lookup, may be named.
const findUnsupportedSpacePermission = (
  permissions: SpacePermission[]
): string | null => {
  if (permissions.some((permission) => !permission.isSelfAuthority)) {
    return 'Only your own spaces can be granted'
  }
  const types = new Set(
    permissions
      .map((permission) => permission.spaceType)
      .filter((type) => type !== '*')
  )
  if (types.size > PDS_OAUTH_MAX_SPACE_TYPES) {
    return `At most ${PDS_OAUTH_MAX_SPACE_TYPES} space types may be granted`
  }
  return null
}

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

/** The `include:` scopes of a list, parsed. */
const getIncludeScopes = (scopes: string[]): IncludeScope[] =>
  scopes.flatMap((value) => IncludeScope.fromString(value) ?? [])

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
    if (!spaces && isPdsSpacePermission(value)) {
      return 'Permissioned spaces are not supported'
    }
  }
  const unsupportedSpace = findUnsupportedSpacePermission(
    getSpacePermissions(scopes)
  )
  if (unsupportedSpace) return unsupportedSpace
  // Parsed, not by prefix: `include?nsid=…` is an include too.
  const includes = getIncludeScopes(scopes)
  if (includes.length > PDS_OAUTH_MAX_INCLUDES) {
    return `At most ${PDS_OAUTH_MAX_INCLUDES} permission sets may be included`
  }
  return null
}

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

// A space permission in its canonical `space:` spelling, a bare
// `space:<type>` given the collections its type declares, as the reference
// provider's `expandSpaceCollections`. A type that declares none stays bare:
// it grants reads and management, and no record writes.
const expandSpaceCollections = (
  value: string,
  types: Map<string, PdsSpaceType>
): string => {
  const permission = SpacePermission.fromString(value)
  if (!permission) return value
  if (permission.spaceType === '*' || permission.hasCollections)
    return permission.toString()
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
 * (`resolvePdsOAuthTokenScope`). Throws `PdsLexiconError`, or
 * `PdsUnsupportedScopeError` for a set whose space permissions can't be
 * granted (another authority, too many types).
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
        ...new Set(granted.filter((value) => !isPdsSpacePermission(value)))
      ].join(' '),
      spaceTitles: {}
    }
  }
  // Again with the permission sets' own space permissions, before any type
  // is looked up.
  const permissions = getSpacePermissions(granted)
  const unsupported = findUnsupportedSpacePermission(permissions)
  if (unsupported) throw new PdsUnsupportedScopeError(unsupported)
  const types = await resolveSpaceTypes(permissions)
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

/** A scope with every `space:` permission taken out. */
export const withoutPdsSpacePermissions = (scope: string): string =>
  scope
    .split(' ')
    .filter((value) => value && !isPdsSpacePermission(value))
    .join(' ')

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
        if (!isPdsSpacePermission(value)) return [value]
        if (!spaces) return []
        const permission = SpacePermission.fromString(value)
        // PAR grants only `self` (a refresh sees it resolved to the DID);
        // drop anything else, or anything unparsable.
        if (
          !permission ||
          (!permission.isSelfAuthority && permission.authority !== did)
        ) {
          return []
        }
        return [
          permission
            .withResolvedAuthority(did as `did:${string}:${string}`)
            .toString()
        ]
      })
    )
  ].join(' ')
}
