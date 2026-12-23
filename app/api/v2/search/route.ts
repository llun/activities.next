import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getActorPerson } from '@/lib/activities/getActorPerson'
import { ephemeralStatusFromNote } from '@/lib/activities/getRemoteStatus'
import { getWebfingerSelf } from '@/lib/activities/getWebfingerSelf'
import type { SearchStatusSort } from '@/lib/database/domains/search/types'
import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import { Database } from '@/lib/database/types'
import { localizeAccounts } from '@/lib/services/accounts/localizeAccount'
import {
  recordRemoteActorBestEffort,
  refreshKnownRemoteActor
} from '@/lib/services/actors/refreshRemoteActor'
import {
  hasLinkedAccount,
  parseBlueskyProfileInput,
  resolveBlueskyProfile
} from '@/lib/services/bluesky/profiles'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { getLocalDomainScope } from '@/lib/services/domains/localScope'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getMastodonStatuses } from '@/lib/services/mastodon/getMastodonStatus'
import {
  resolveActorIdParam,
  resolveStatusIdParam
} from '@/lib/services/mastodon/resolveClientId'
import { filterSearchStatuses } from '@/lib/services/search/filterSearchStatuses'
import {
  type ParsedSearchQuery,
  parseSearchQuery
} from '@/lib/services/search/parseSearchQuery'
import { getSearchQueryEmbedding } from '@/lib/services/search/semantic/semanticSearch'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { getReadableStatusAndFetchedNoteForAction } from '@/lib/services/statuses/getReadableStatusForAction'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { Scope } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { Status } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { Tag } from '@/lib/types/mastodon/tag'
import {
  BLUESKY_BRIDGE_DOMAIN,
  parseAccountHandle,
  parseBlueskyBridgeQuery,
  parseProfileUrlAccountHandle
} from '@/lib/utils/accountHandle'
import { normalizeActorId } from '@/lib/utils/activitypub'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { clampedLimit } from '@/lib/utils/clampedLimit'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_401,
  apiRateLimitedResponse,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/utils/searchQueryLimits'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

import { checkSearchResolveRateLimit } from './rateLimit'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

export const OPTIONS = defaultOptions(CORS_HEADERS)

type RouteParams = Record<string, never>

type SearchType = 'accounts' | 'statuses' | 'hashtags'

const SearchTypeParam = z
  .enum(['account', 'accounts', 'status', 'statuses', 'hashtag', 'hashtags'])
  .transform((value): SearchType => {
    if (value === 'account') return 'accounts'
    if (value === 'status') return 'statuses'
    if (value === 'hashtag') return 'hashtags'
    return value
  })

const FALSE_VALUES = new Set(['false', '0', 'f', 'no', 'n', 'off'])

const BooleanParam = z.string().transform((value) => {
  const normalized = value.trim().toLowerCase()
  if (normalized.length === 0) return undefined
  if (FALSE_VALUES.has(normalized)) return false
  return true
})

const SearchFormatParam = z
  .string()
  .transform((value): 'activities_next' | undefined =>
    value === 'activities_next' ? value : undefined
  )

// Not a Mastodon parameter: the web app asks for `relevance`. Anything else,
// including a missing value, is Mastodon's newest-first order.
const SearchSortParam = z
  .string()
  .transform((value): SearchStatusSort =>
    value === 'relevance' ? 'relevance' : 'latest'
  )

const SearchParams = z.object({
  q: z.string().max(MAX_SEARCH_QUERY_LENGTH),
  sort: SearchSortParam.optional(),
  type: SearchTypeParam.optional(),
  // The app search UI still consumes Mastodon-shaped accounts and hashtags;
  // this format flag only keeps statuses in the app's domain shape.
  format: SearchFormatParam.optional(),
  resolve: BooleanParam.optional(),
  following: BooleanParam.optional(),
  exclude_unreviewed: BooleanParam.optional(),
  account_id: z.string().optional(),
  max_id: z.string().optional(),
  min_id: z.string().optional(),
  limit: clampedLimit(40, 20),
  // offset deliberately stays a plain optional schema (not clampedOffset): this
  // route distinguishes `offset === undefined` from `0` to gate which results
  // require auth, and clampedOffset's default(0) would erase that distinction.
  offset: z.coerce.number().int().min(0).optional()
})

type ParsedSearchParams = z.infer<typeof SearchParams>

const emptySearchResult = {
  accounts: [],
  statuses: [],
  hashtags: []
}

const getQueryParams = (req: NextRequest) =>
  Object.fromEntries(new URL(req.url).searchParams)

const isUrl = (value: string) => {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

// account_id-shaped lookup ids (account.id, account.url, the account_id
// search param) resolve through the actor id space: raw URI, UUIDv7
// publicId, or legacy colon/apurl_ form. The isUrl fast path mirrors
// resolveActorIdParam's own raw-URL passthrough so a plain URL never
// round-trips through the resolver.
const resolveSearchAccountId = async (
  database: Pick<Database, 'getActorIdByPublicId'>,
  value?: string | null
): Promise<string | null> => {
  if (!value) return null
  return normalizeActorId(
    isUrl(value) ? value : await resolveActorIdParam(database, value)
  )
}

// status_id-shaped lookup ids (status.id, status.url, the resolved status,
// max_id/min_id cursors) resolve through the status id space.
const resolveSearchStatusId = async (
  database: Pick<Database, 'getStatusIdByPublicId'>,
  value?: string | null
): Promise<string | null> => {
  if (!value) return null
  return normalizeActorId(
    isUrl(value) ? value : await resolveStatusIdParam(database, value)
  )
}

const dedupeStrings = (values: string[]) => [...new Set(values)]

const normalizeAccountLookupId = async (
  database: Pick<Database, 'getActorIdByPublicId'>,
  value?: string | null
) => (await resolveSearchAccountId(database, value)) ?? ''

const normalizeStatusLookupId = async (
  database: Pick<Database, 'getStatusIdByPublicId'>,
  value?: string | null
) => (await resolveSearchStatusId(database, value)) ?? ''

const getCanonicalAccountActorId = async ({
  query,
  signingActor
}: {
  query: string
  signingActor?: Actor
}) => {
  const handle = parseProfileUrlAccountHandle(query)
  if (!handle) {
    const person = await getActorPerson({
      actorId: query,
      signingActor
    })
    return normalizeActorId(person?.id) ?? query
  }

  return (
    (await getWebfingerSelf({
      account: `${handle.username}@${handle.domain}`
    })) ?? query
  )
}

const orderAccountsByIds = async ({
  database,
  accounts,
  ids
}: {
  database: Pick<Database, 'getActorIdByPublicId'>
  accounts: MastodonAccount[]
  ids: string[]
}) => {
  const accountsByLookupId = new Map<string, MastodonAccount>()

  for (const account of accounts) {
    // Key on the fields that are already ActivityPub URIs. `uri` IS the stored
    // actor id these results were looked up by, and `url` is the profile URL,
    // so both normalize without touching the database. `account.id` is NOT a
    // candidate: it is a publicId now, and only a point query decodes one — a
    // sequential round trip per result on an abortable typeahead search, where
    // it used to be a synchronous decode. Same reason getMastodonStatuses keys
    // its account cache on `uri`.
    for (const key of [account.uri, account.url]) {
      const lookupId = normalizeActorId(key)
      if (lookupId) accountsByLookupId.set(lookupId, account)
    }
  }

  const lookupIds = await Promise.all(
    ids.map((id) => normalizeAccountLookupId(database, id))
  )
  return lookupIds
    .map((lookupId) => accountsByLookupId.get(lookupId))
    .filter((account): account is MastodonAccount => Boolean(account))
}

const getStatusLookupIds = (status: Status) => {
  const ids = [status.id]
  if ('url' in status && typeof status.url === 'string') ids.push(status.url)
  return ids
}

const orderStatusesByIds = async ({
  database,
  statuses,
  ids
}: {
  database: Pick<Database, 'getStatusIdByPublicId'>
  statuses: Status[]
  ids: string[]
}) => {
  const statusesByLookupId = new Map<string, Status>()

  for (const status of statuses) {
    for (const key of getStatusLookupIds(status)) {
      const lookupId = await normalizeStatusLookupId(database, key)
      if (lookupId) statusesByLookupId.set(lookupId, status)
    }
  }

  const lookupIds = await Promise.all(
    ids.map((id) => normalizeStatusLookupId(database, id))
  )
  return lookupIds
    .map((lookupId) => statusesByLookupId.get(lookupId))
    .filter((status): status is Status => Boolean(status))
}

const canIncludeAccount = async ({
  database,
  actorId,
  currentActor,
  following
}: {
  database: Database
  actorId: string
  currentActor: Actor | null
  following: boolean
}) => {
  if (!following) return true
  if (!currentActor) return false
  // Mastodon counts the searcher among the accounts they follow (see
  // applyFollowingFilter), so a following-filtered lookup of your own URL
  // still finds you, as the indexed search does.
  if (actorId === currentActor.id) return true

  if (isBlueskyId(actorId)) {
    return Boolean(
      await database.getBlueskyFollow({
        actorId: currentActor.id,
        targetActorId: actorId
      })
    )
  }

  return database.isCurrentActorFollowing({
    currentActorId: currentActor.id,
    followingActorId: actorId
  })
}

const resolveAccountId = async ({
  database,
  currentActor,
  query,
  resolve,
  following,
  signingActor,
  accessDomain
}: {
  database: Database
  currentActor: Actor | null
  query: string
  resolve: boolean
  following: boolean
  signingActor?: Actor
  accessDomain: string
}) => {
  if (!resolve) return null

  if (isUrl(query)) {
    const existingActor = await database.getActorFromId({ id: query })
    // An unknown URL is gated on its own host before the (instance-signed)
    // fetch: `getActorPerson` vets only the hosts it is redirected or pointed
    // to, never the one it was asked for.
    if (!existingActor && !(await canFederateWithDomain(database, query))) {
      return null
    }
    const canonicalActorId = existingActor
      ? query
      : await getCanonicalAccountActorId({
          query,
          signingActor
        })
    const persistedActor =
      existingActor ??
      (canonicalActorId === query
        ? null
        : await database.getActorFromId({ id: canonicalActorId }))
    // A resolved exact match feeds the profile header in most clients, so a
    // known remote actor is refreshed (stale profile + counter sync) before
    // serialization; unknown actors are recorded as before. resolve=true
    // already requires an authenticated viewer at the route boundary.
    const actor = persistedActor
      ? await refreshKnownRemoteActor({
          database,
          actor: persistedActor,
          signingActor
        })
      : await recordRemoteActorBestEffort({
          actorId: canonicalActorId,
          database,
          signingActor
        })
    if (
      actor &&
      (await canIncludeAccount({
        database,
        actorId: actor.id,
        currentActor,
        following
      }))
    ) {
      return actor.id
    }
    return null
  }

  const handle = query.includes('@')
    ? parseAccountHandle(query)
    : { username: query, domain: accessDomain }
  if (!handle) return null

  let actor = await database.getActorFromUsername(handle)
  if (actor) {
    // Same refresh as the URL branch: handle searches with resolve=true are
    // how apps open remote profiles, and the header is built from this result.
    actor = await refreshKnownRemoteActor({ database, actor, signingActor })
  } else if (
    query.includes('@') &&
    !(await isLocalDomain(database, handle.domain))
  ) {
    const actorId = await getWebfingerSelf({
      account: `${handle.username}@${handle.domain}`
    })
    actor = actorId
      ? await recordRemoteActorBestEffort({
          actorId,
          database,
          signingActor
        })
      : null
  }

  if (
    actor &&
    (await canIncludeAccount({
      database,
      actorId: actor.id,
      currentActor,
      following
    }))
  ) {
    return actor.id
  }

  return null
}

// A Bluesky handle or bsky.app profile link resolves to its Bridgy Fed actor
// when the query does not resolve as it is (a local dotted username wins), and
// only while the instance federates with the bridge. A bsky.app link skips the
// direct attempt: fetching that page as an actor can only fail.
const resolveAccountIdOrBlueskyBridge = async (
  params: Parameters<typeof resolveAccountId>[0]
) => {
  // With a linked Bluesky account, a Bluesky handle (also as
  // `handle@bsky.app`), DID or bsky.app profile link resolves natively through
  // that account instead. A bare handle still tries the local username first.
  const { database, currentActor, query } = params
  if (
    params.resolve &&
    currentActor &&
    parseBlueskyProfileInput(query) !== null &&
    (await hasLinkedAccount(database, currentActor))
  ) {
    const localName = query.replace(/^@/, '')
    const localId =
      isUrl(query) || localName.includes('@')
        ? null
        : await resolveAccountId({ ...params, query: localName })
    if (localId) return localId
    const blueskyId = await resolveBlueskyProfile(database, currentActor, query)
    return blueskyId &&
      (await canIncludeAccount({
        database,
        actorId: blueskyId,
        currentActor,
        following: params.following
      }))
      ? blueskyId
      : null
  }
  const bridgeQuery = params.resolve
    ? parseBlueskyBridgeQuery(params.query)
    : null
  // The direct attempt drops a leading `@`, so `@alice.example.com` is tried
  // as the local username `alice.example.com` before the bridge.
  const directId = !bridgeQuery
    ? await resolveAccountId(params)
    : isUrl(params.query)
      ? null
      : await resolveAccountId({
          ...params,
          query: params.query.replace(/^@/, '')
        })
  if (
    directId ||
    !bridgeQuery ||
    !(await canFederateWithDomain(params.database, BLUESKY_BRIDGE_DOMAIN))
  ) {
    return directId
  }
  return resolveAccountId({ ...params, query: bridgeQuery })
}

const getResolvedStatus = async ({
  database,
  currentActor,
  query,
  resolve,
  signingActor
}: {
  database: Database
  currentActor: Actor
  query: string
  resolve: boolean
  signingActor?: Actor
}) => {
  if (!resolve || !isUrl(query)) return null

  // Local lookups stay scoped to the requesting user (visibility filtering),
  // but the remote fetch + actor recording are server-to-server federation
  // calls and must be signed by the instance actor, not the viewer.
  const localStatus =
    (await database.getStatus({
      statusId: query,
      currentActorId: currentActor.id
    })) ??
    // The url lookup is the one that actually fires for a pasted permalink (a
    // status's `url` is never its `id`), so it needs the same viewer as the id
    // lookup above — otherwise the resolved hit renders with no reaction, like
    // or bookmark state while the indexed hits beside it render with it.
    (await database.getStatusFromUrl({
      url: query,
      currentActorId: currentActor.id
    }))

  // A remote resolve used to be purely ephemeral: nothing was stored, so a
  // like or reply from the search result failed. Mastodon stores the status
  // here, so the store-first helper runs before the ephemeral conversion. The
  // helper refuses served domains, non-public notes and rows the viewer
  // cannot read (an existing but unreadable local row makes it return null
  // rather than leak it).
  const stored = localStatus
    ? null
    : await getReadableStatusAndFetchedNoteForAction({
        database,
        statusId: query,
        currentActor
      })
  const storedStatus = stored?.status ?? null

  // The helper already fetched the note once. When storing it or re-reading
  // the stored row failed, build the ephemeral status from that note instead
  // of fetching the same URL a second time (a dead host would otherwise pay
  // the fetch timeout twice). A refusal with no note means null with no
  // fallback fetch.
  const status =
    localStatus ??
    storedStatus ??
    (stored?.fetchedNote
      ? await ephemeralStatusFromNote({
          note: stored.fetchedNote,
          signingActor
        })
      : null)

  if (!status) return null

  // Only the ephemeral path needs the actor recorded: the stored path
  // persisted the actor alongside the note, and the local path recorded it
  // when it was first fetched.
  if (!localStatus && !storedStatus) {
    const actor = await recordRemoteActorBestEffort({
      actorId: status.actorId,
      database,
      signingActor
    })
    if (!actor) return null
  }

  const canRead = await canActorReadStatus({
    database,
    status,
    currentActor
  })
  return canRead ? status : null
}

const searchAccounts = async ({
  database,
  currentActor,
  params,
  query,
  allowRemoteResolve,
  limit,
  offset,
  signingActor,
  accessDomain,
  scope
}: {
  database: Database
  currentActor: Actor | null
  params: ParsedSearchParams
  query: string
  allowRemoteResolve: boolean
  limit: number
  offset: number
  signingActor?: Actor
  accessDomain: string
  scope: LocalDomainScope | null
}) => {
  const [resolvedAccountId, indexedIds] = await Promise.all([
    offset === 0
      ? resolveAccountIdOrBlueskyBridge({
          database,
          currentActor,
          query,
          resolve: (params.resolve ?? false) && allowRemoteResolve,
          following: params.following ?? false,
          signingActor,
          accessDomain
        })
      : Promise.resolve(null),
    database.searchAccountIds({
      q: query,
      limit,
      offset,
      localDomain: accessDomain,
      scope,
      // Bluesky accounts are for signed-in viewers only.
      ...(currentActor ? {} : { excludeBluesky: true }),
      ...(params.following && currentActor
        ? { followingActorId: currentActor.id }
        : {})
    })
  ])
  const ids = dedupeStrings(
    [resolvedAccountId, ...indexedIds].filter(
      (id): id is string => typeof id === 'string'
    )
  ).slice(0, limit)

  const accounts = await database.getMastodonActorsFromIds({
    ids,
    ...(currentActor ? { signedIn: true } : {})
  })
  return orderAccountsByIds({ database, accounts, ids })
}

const searchHashtags = async ({
  database,
  params,
  query,
  limit,
  offset,
  scope
}: {
  database: Database
  params: ParsedSearchParams
  query: string
  limit: number
  offset: number
  scope: LocalDomainScope | null
}) => {
  const hashtags = await database.searchHashtags({
    q: query,
    limit,
    offset,
    excludeUnreviewed: params.exclude_unreviewed ?? false,
    scope
  })

  return hashtags.flatMap((hashtag) => {
    const parsed = Tag.safeParse(hashtag)
    return parsed.success ? [parsed.data] : []
  })
}

const searchStatuses = async ({
  database,
  currentActor,
  params,
  query,
  parsedQuery,
  limit,
  offset,
  signingActor,
  accessDomain,
  scope
}: {
  database: Database
  currentActor: Actor
  params: ParsedSearchParams
  query: string
  parsedQuery: ParsedSearchQuery
  limit: number
  offset: number
  signingActor?: Actor
  accessDomain: string
  scope: LocalDomainScope | null
}) => {
  const indexedLimit = limit * 2
  // account_id/max_id/min_id must be resolved to real ids before they reach
  // database.searchStatusIds (a raw client-supplied publicId or colon-form id
  // means nothing to the SQL layer), so resolve them ahead of the
  // Promise.all below rather than inline in the searchStatusIds call.
  const [accountId, maxId, minId] = await Promise.all([
    resolveSearchAccountId(database, params.account_id),
    resolveSearchStatusId(database, params.max_id),
    resolveSearchStatusId(database, params.min_id)
  ])
  // Semantic search, when on, adds the nearest posts by meaning to a
  // relevance search; it counts against the search rate limit (once per
  // request) and falls back to keyword results on any failure.
  const semantic = await getSearchQueryEmbedding({
    parsedQuery,
    sort: params.sort ?? 'latest',
    consumeRateLimit: () =>
      params.resolve === true ||
      checkSearchResolveRateLimit(currentActor.id).allowed
  })
  const [resolvedStatus, indexedIds] = await Promise.all([
    // A URL to resolve is the whole query, never one with operators.
    offset === 0 && !parsedQuery.hasOperators
      ? getResolvedStatus({
          database,
          currentActor,
          query,
          resolve: params.resolve ?? false,
          signingActor
        })
      : Promise.resolve(null),
    database.searchStatusIds({
      q: query,
      parsedQuery,
      sort: params.sort ?? 'latest',
      localDomain: accessDomain,
      scope,
      limit: indexedLimit,
      offset,
      currentActorId: currentActor.id,
      currentActorUsername: currentActor.username,
      currentActorDomain: currentActor.domain,
      accountId,
      maxId,
      minId,
      ...(semantic ? { semantic } : {})
    })
  ])

  const resolvedStatusId = await normalizeStatusLookupId(
    database,
    resolvedStatus?.id
  )
  const dedupedIds = dedupeStrings(
    indexedIds.filter((id): id is string => typeof id === 'string')
  )
  const dedupedLookupIds = await Promise.all(
    dedupedIds.map((id) => normalizeStatusLookupId(database, id))
  )
  const ids = dedupedIds
    .filter((_, index) => dedupedLookupIds[index] !== resolvedStatusId)
    .slice(0, resolvedStatus ? indexedLimit - 1 : indexedLimit)

  if (ids.length === 0) {
    return resolvedStatus
      ? filterSearchStatuses({
          database,
          viewerId: currentActor.id,
          viewerUsername: currentActor.username,
          viewerDomain: currentActor.domain,
          statuses: [resolvedStatus]
        })
      : []
  }

  const statuses = await database.getStatusesByIds({
    statusIds: ids,
    currentActorId: currentActor.id,
    visibleToActorId: currentActor.id
  })
  const orderedStatuses = await orderStatusesByIds({
    database,
    statuses,
    ids
  })
  return (
    await filterSearchStatuses({
      database,
      viewerId: currentActor.id,
      viewerUsername: currentActor.username,
      viewerDomain: currentActor.domain,
      statuses: [resolvedStatus, ...orderedStatuses].filter(
        (status): status is Status => Boolean(status)
      )
    })
  ).slice(0, limit)
}

const requiresAuthentication = ({ params }: { params: ParsedSearchParams }) => {
  const includesAccounts = !params.type || params.type === 'accounts'

  return (
    params.type === 'statuses' ||
    params.resolve === true ||
    (params.following === true && includesAccounts) ||
    // Mastodon requires auth when offset is present, even when the value is 0.
    params.offset !== undefined
  )
}

export const GET = traceApiRoute(
  'search',
  OptionalOAuthGuard<RouteParams>(
    [Scope.enum['read:search']],
    async (req, context) => {
      const parsedParams = SearchParams.safeParse(getQueryParams(req))
      if (!parsedParams.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }

      const { database, currentActor } = context
      const params = parsedParams.data
      const query = params.q.trim()
      const limit = params.limit
      // Mastodon ignores offset unless an explicit search type is provided.
      const offset = params.type ? (params.offset ?? 0) : 0

      if (!currentActor && requiresAuthentication({ params })) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_401,
          responseStatusCode: 401
        })
      }

      if (params.resolve === true && currentActor) {
        const rateLimit = checkSearchResolveRateLimit(currentActor.id)
        if (!rateLimit.allowed) {
          return apiRateLimitedResponse(
            req,
            rateLimit.retryAfterSeconds,
            CORS_HEADERS
          )
        }
      }

      if (query.length === 0) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: emptySearchResult
        })
      }

      // Post search reads Mastodon's operators (from:, has:, "phrases",
      // -exclusions); accounts and hashtags search the plain words alone, and
      // nothing when a query is all operators.
      const parsedQuery = parseSearchQuery(query)
      const plainQuery = parsedQuery.hasOperators
        ? parsedQuery.plainText.trim()
        : query
      const includeAccounts =
        (!params.type || params.type === 'accounts') && plainQuery.length > 0
      const includeHashtags =
        (!params.type || params.type === 'hashtags') && plainQuery.length > 0
      const includeStatuses =
        Boolean(currentActor) && (!params.type || params.type === 'statuses')

      // Only `resolve=true` (on the first page) dereferences a remote actor or
      // status, and those server-to-server fetches must be signed by the
      // dedicated headless instance actor — not the requesting user. Secure-mode
      // remotes reject unsigned/unverifiable requests, and on multi-domain
      // setups the viewer's key may not be publicly resolvable, so viewer-signed
      // resolution silently fails. Index search and visibility checks stay
      // user-scoped (`currentActor`) and are untouched. Resolution is
      // best-effort: a missing/failed signer degrades to an unsigned fetch
      // rather than failing the whole search.
      const accessDomain = headerHost(req.headers)
      const scope = await getLocalDomainScope(database, accessDomain)
      // A query with an operator is never resolved remotely.
      const requiresRemoteSigner =
        params.resolve === true && offset === 0 && !parsedQuery.hasOperators
      const signingActor = requiresRemoteSigner
        ? await getFederationSigningActor(database, currentActor).catch(
            (error) => {
              logger.warn({
                message:
                  'Failed to resolve federation signing actor for remote search resolution; falling back to an unsigned request',
                error: error instanceof Error ? error.message : String(error)
              })
              return undefined
            }
          )
        : undefined

      const [accounts, hashtags, domainStatuses] = await Promise.all([
        includeAccounts
          ? searchAccounts({
              database,
              currentActor,
              params,
              query: plainQuery,
              allowRemoteResolve: !parsedQuery.hasOperators,
              limit,
              offset,
              signingActor,
              accessDomain,
              scope
            })
          : [],
        includeHashtags
          ? searchHashtags({
              database,
              params,
              query: plainQuery,
              limit,
              offset,
              scope
            })
          : [],
        includeStatuses && currentActor
          ? searchStatuses({
              database,
              currentActor,
              params,
              query,
              parsedQuery,
              limit,
              offset,
              signingActor,
              accessDomain,
              scope
            })
          : []
      ])
      const statuses =
        params.format === 'activities_next'
          ? prepareStatusesForWeb(domainStatuses)
          : domainStatuses.length === 0
            ? []
            : await getMastodonStatuses(
                database,
                domainStatuses,
                currentActor?.id
              )

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: {
          accounts: localizeAccounts(accounts, accessDomain),
          statuses,
          hashtags
        }
      })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS) }
  )
)
