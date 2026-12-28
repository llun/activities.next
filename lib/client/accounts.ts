import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import type { TimelineContext } from '@/lib/types/domain/timeline'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import type { Rule as MastodonRule } from '@/lib/types/mastodon/rule'
import { toIdPathSegment } from '@/lib/utils/urlToId'

import { throwApiError } from './http'
import { forgetListPlaces } from './listPlaceChanges'

export type ReportCategory = 'spam' | 'legal' | 'violation' | 'other'

export interface CreateReportParams {
  targetActorId: string
  statusId?: string
  category?: ReportCategory
  comment?: string
  /** The server rules the report cites; the server files it as a violation. */
  ruleIds?: string[]
  /** Also send an anonymous copy to the reported account's own server. */
  forward?: boolean
  /**
   * A Bluesky account: also send the report to Bluesky's moderators from the
   * reporter's linked account, which names them.
   */
  forwardToBluesky?: boolean
}

/**
 * Reports an account (optionally tied to a status) using the
 * Mastodon-compatible reports API.
 * @see https://docs.joinmastodon.org/methods/reports/#post
 */
export const createReport = async ({
  targetActorId,
  statusId,
  category,
  comment,
  ruleIds,
  forward,
  forwardToBluesky
}: CreateReportParams): Promise<boolean> => {
  const response = await fetch('/api/v1/reports', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    // Ids in a JSON body are never re-encoded: /api/v1/reports resolves
    // `account_id`/`status_ids` through resolveActorIdParam /
    // resolveStatusIdParams, which take a publicId, a legacy colon/`apurl_`
    // id, or a raw AP URI as-is.
    body: JSON.stringify({
      account_id: targetActorId,
      ...(statusId ? { status_ids: [statusId] } : {}),
      ...(category ? { category } : {}),
      ...(comment ? { comment } : {}),
      ...(ruleIds && ruleIds.length > 0 ? { rule_ids: ruleIds } : {}),
      ...(forward ? { forward: true } : {}),
      ...(forwardToBluesky ? { forward_to_bluesky: true } : {})
    })
  })
  return response.status === 200
}

/**
 * The rules a report can cite: the server rules, then the visited domain's
 * own (the same list the reports route checks `rule_ids` against).
 * @see https://docs.joinmastodon.org/methods/instance/#rules
 */
export const getInstanceRules = async (): Promise<MastodonRule[]> => {
  const response = await fetch('/api/v1/instance/rules', {
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) await throwApiError(response, 'Failed to load the rules')
  return (await response.json()) as MastodonRule[]
}

export interface FollowParams {
  targetActorId: string
}

export type FollowStatusType = 'not_following' | 'requested' | 'following'

/**
 * Gets the follow status of the current user to the target actor
 * @returns 'following' if actively following, 'requested' if follow is pending approval, 'not_following' otherwise
 * @see https://docs.joinmastodon.org/methods/accounts/#relationships
 */
export const getFollowStatus = async ({
  targetActorId
}: FollowParams): Promise<FollowStatusType> => {
  const response = await fetch(
    `/api/v1/accounts/relationships?id[]=${encodeURIComponent(targetActorId)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    }
  )
  if (response.status !== 200) {
    return 'not_following'
  }

  const relationships = await response.json()
  if (!relationships.length) return 'not_following'

  const relationship = relationships[0]
  if (relationship.following === true) {
    return 'following'
  }
  if (relationship.requested === true) {
    return 'requested'
  }
  return 'not_following'
}

/**
 * Checks if current user is following the target actor using Mastodon-compatible API
 * @deprecated Use getFollowStatus for more detailed status including pending requests
 * @see https://docs.joinmastodon.org/methods/accounts/#relationships
 */
export const isFollowing = async ({ targetActorId }: FollowParams) => {
  const status = await getFollowStatus({ targetActorId })
  return status === 'following'
}

/**
 * Follows an account using Mastodon-compatible API. Throws an
 * ApiRequestError carrying the API's `{ error }` message when refused.
 * @see https://docs.joinmastodon.org/methods/accounts/#follow
 */
export const follow = async ({ targetActorId }: FollowParams) => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/follow`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  // The route's `{ error }` says why (a Bluesky follow needs a linked account).
  if (response.status !== 200) {
    await throwApiError(response, 'Could not follow this account.')
  }
  // The lists kept for Back stay: a follow only adds posts they may show.
  return true
}

/**
 * Changes what an existing follow does: post alerts (`notify`) and whether
 * the account's reposts show in Home (`reblogs`), through Mastodon's follow
 * endpoint, which updates a follow that already exists in place. Returns the
 * new relationship; throws an ApiRequestError carrying the API's `{ error }`
 * message when refused.
 * @see https://docs.joinmastodon.org/methods/accounts/#follow
 */
export const updateFollowPreferences = async ({
  targetActorId,
  notify,
  reblogs
}: FollowParams & {
  notify?: boolean
  reblogs?: boolean
}): Promise<MastodonRelationship> => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/follow`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      ...(notify !== undefined ? { notify } : {}),
      ...(reblogs !== undefined ? { reblogs } : {})
    })
  })
  if (response.status !== 200) {
    await throwApiError(response, 'Could not change this follow.')
  }
  if (reblogs !== undefined) forgetListPlaces()
  return (await response.json()) as MastodonRelationship
}

/**
 * Unfollows an account using Mastodon-compatible API. Throws an
 * ApiRequestError carrying the API's `{ error }` message when refused.
 * @see https://docs.joinmastodon.org/methods/accounts/#unfollow
 */
export const unfollow = async ({ targetActorId }: FollowParams) => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/unfollow`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  if (response.status !== 200) {
    await throwApiError(response, 'Could not unfollow this account.')
  }
  forgetListPlaces()
  return true
}

export interface FollowRequestParams {
  id: string
}

const respondToFollowRequest = async (
  id: string,
  action: 'authorize' | 'reject'
) => {
  const response = await fetch(
    `/api/v1/follow_requests/${encodeURIComponent(id)}/${action}`,
    {
      method: 'POST'
    }
  )
  return response.ok
}

/**
 * Accepts a pending follow request using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/follow_requests/#accept
 */
export const acceptFollowRequest = ({ id }: FollowRequestParams) =>
  respondToFollowRequest(id, 'authorize')

/**
 * Rejects a pending follow request using Mastodon-compatible API
 * @see https://docs.joinmastodon.org/methods/follow_requests/#reject
 */
export const rejectFollowRequest = ({ id }: FollowRequestParams) =>
  respondToFollowRequest(id, 'reject')

export interface SwitchActorParams {
  actorId: string
}

/**
 * Switches the current session to another actor owned by the account
 */
export const switchActor = async ({ actorId }: SwitchActorParams) => {
  const response = await fetch('/api/v1/actors/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actorId })
  })
  // Not every switch loads a new document (`/auth/select-actor`).
  if (response.ok) forgetListPlaces()
  return response.ok
}

export interface ActorDomainsResult {
  domains: string[]
  host: string
}

export interface GetActorDomainsParams {
  signal?: AbortSignal
}

/**
 * Fetches the allowed domains for actor creation
 */
export const getActorDomains = async ({
  signal
}: GetActorDomainsParams = {}): Promise<ActorDomainsResult> => {
  const response = await fetch('/api/v1/actors/domains', {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    },
    signal
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to fetch profile domains')
  }

  const data = await response.json()
  return {
    domains: Array.isArray(data?.domains) ? data.domains : [],
    host: typeof data?.host === 'string' ? data.host : ''
  }
}

export interface CreateActorParams {
  username: string
  domain?: string
}

export interface CreateActorResult {
  id: string
  username: string
  domain: string
}

/**
 * Creates a new actor for the current account
 */
export const createActor = async ({
  username,
  domain
}: CreateActorParams): Promise<CreateActorResult> => {
  const response = await fetch('/api/v1/actors', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      username,
      domain
    })
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to create profile')
  }

  return (await response.json()) as CreateActorResult
}

export interface CancelActorDeletionParams {
  actorId: string
}

export interface CancelActorDeletionResult {
  actorId: string
  status: string
}

/**
 * Cancels a scheduled actor deletion
 */
export const cancelActorDeletion = async ({
  actorId
}: CancelActorDeletionParams): Promise<CancelActorDeletionResult> => {
  const response = await fetch('/api/v1/actors/cancel-deletion', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ actorId })
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to cancel profile deletion')
  }

  return (await response.json()) as CancelActorDeletionResult
}

export interface SetDefaultActorParams {
  actorId: string
}

export interface SetDefaultActorResult {
  defaultActorId: string
  id: string
  username: string
  domain: string
}

/**
 * Sets the default actor for the current account
 */
export const setDefaultActor = async ({
  actorId
}: SetDefaultActorParams): Promise<SetDefaultActorResult> => {
  const response = await fetch('/api/v1/actors/default', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ actorId })
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to update default profile')
  }

  return (await response.json()) as SetDefaultActorResult
}

export interface DeleteActorParams {
  actorId: string
  delayDays?: number
}

export interface DeleteActorResult {
  actorId: string
  status: string
  scheduledAt: string | null
  immediate: boolean
}

/**
 * Schedules or immediately executes deletion of an actor
 */
export const deleteActor = async ({
  actorId,
  delayDays = 0
}: DeleteActorParams): Promise<DeleteActorResult> => {
  const response = await fetch('/api/v1/actors/delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ actorId, delayDays })
  })

  if (!response.ok) {
    await throwApiError(response, 'Failed to delete profile')
  }

  return (await response.json()) as DeleteActorResult
}

export interface DeleteAccountMediaParams {
  mediaId: string
}

/**
 * Deletes a media item owned by the current account
 */
export const deleteAccountMedia = async ({
  mediaId
}: DeleteAccountMediaParams): Promise<boolean> => {
  const response = await fetch(
    `/api/v1/accounts/media/${encodeURIComponent(mediaId)}`,
    {
      method: 'DELETE'
    }
  )

  if (!response.ok) {
    await throwApiError(response, 'Failed to delete media')
  }

  return true
}

/**
 * Gets relationship between current user and target actor
 * @see https://docs.joinmastodon.org/methods/accounts/#relationships
 */
export const getRelationship = async ({
  targetActorId
}: FollowParams): Promise<MastodonRelationship | null> => {
  const response = await fetch(
    `/api/v1/accounts/relationships?id[]=${encodeURIComponent(targetActorId)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      }
    }
  )
  if (response.status !== 200) return null

  const relationships = (await response.json()) as MastodonRelationship[]
  return relationships[0] ?? null
}

const RELATIONSHIPS_PER_REQUEST = 40

/**
 * The viewer's relationship with each account, keyed by the id asked for, in
 * one request per 40 ids (Mastodon's cap). An id missing from the answer
 * (the server could not resolve it, or failed on it) and every id of a
 * failed request is left out, so a caller never takes "unknown" for "not
 * following".
 * @see https://docs.joinmastodon.org/methods/accounts/#relationships
 */
export const getRelationships = async ({
  targetActorIds
}: {
  targetActorIds: string[]
}): Promise<Map<string, MastodonRelationship>> => {
  const result = new Map<string, MastodonRelationship>()
  const ids = Array.from(new Set(targetActorIds))
  for (let start = 0; start < ids.length; start += RELATIONSHIPS_PER_REQUEST) {
    const chunk = ids.slice(start, start + RELATIONSHIPS_PER_REQUEST)
    const query = chunk.map((id) => `id[]=${encodeURIComponent(id)}`).join('&')
    const response = await fetch(`/api/v1/accounts/relationships?${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    }).catch(() => null)
    if (response?.status !== 200) continue
    const relationships = (await response.json().catch(() => null)) as
      MastodonRelationship[] | null
    if (!Array.isArray(relationships)) continue
    // The answer keeps the request's order and drops only ids it could not
    // answer for: whole, it lines up by position; short, by id.
    if (relationships.length === chunk.length) {
      chunk.forEach((id, index) => result.set(id, relationships[index]))
      continue
    }
    const byId = new Map(relationships.map((item) => [item.id, item]))
    chunk.forEach((id) => {
      const relationship = byId.get(id)
      if (relationship) result.set(id, relationship)
    })
  }
  return result
}

export const block = async ({
  targetActorId
}: FollowParams): Promise<MastodonRelationship | null> => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/block`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  if (response.status !== 200) return null
  forgetListPlaces()
  return (await response.json()) as MastodonRelationship
}

export const unblock = async ({
  targetActorId
}: FollowParams): Promise<MastodonRelationship | null> => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/unblock`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  if (response.status !== 200) return null
  forgetListPlaces()
  return (await response.json()) as MastodonRelationship
}

export interface GetBlocksParams {
  limit?: number
  maxId?: string
  minId?: string
}

export interface GetBlocksResult {
  accounts: MastodonAccount[]
  nextMaxId: string | null
  prevMinId: string | null
}

export const getCursorFromLinkHeader = (
  linkHeader: string | null,
  rel: string
) => {
  if (!linkHeader) return null

  const links = linkHeader.split(',').map((item) => item.trim())
  const matchingLink = links.find((link) => link.endsWith(`rel="${rel}"`))
  const url = matchingLink?.match(/<([^>]+)>/)?.[1]
  if (!url) return null

  return new URL(url).searchParams.get(rel === 'next' ? 'max_id' : 'min_id')
}

export const getBlocks = async ({
  limit,
  maxId,
  minId
}: GetBlocksParams = {}): Promise<GetBlocksResult> => {
  const url = new URL(`${window.origin}/api/v1/blocks`)
  if (limit) url.searchParams.set('limit', `${limit}`)
  if (maxId) url.searchParams.set('max_id', maxId)
  if (minId) url.searchParams.set('min_id', minId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    return { accounts: [], nextMaxId: null, prevMinId: null }
  }

  const linkHeader = response.headers.get('Link')
  return {
    accounts: (await response.json()) as MastodonAccount[],
    nextMaxId: getCursorFromLinkHeader(linkHeader, 'next'),
    prevMinId: getCursorFromLinkHeader(linkHeader, 'prev')
  }
}

export interface MuteParams {
  targetActorId: string
  notifications?: boolean
}

export const mute = async ({
  targetActorId,
  notifications
}: MuteParams): Promise<MastodonRelationship | null> => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/mute`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(notifications === undefined ? {} : { notifications })
  })
  if (response.status !== 200) return null
  forgetListPlaces()
  return (await response.json()) as MastodonRelationship
}

export const unmute = async ({
  targetActorId
}: FollowParams): Promise<MastodonRelationship | null> => {
  const encodedId = toIdPathSegment(targetActorId)
  const response = await fetch(`/api/v1/accounts/${encodedId}/unmute`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  if (response.status !== 200) return null
  forgetListPlaces()
  return (await response.json()) as MastodonRelationship
}

export interface GetMutesParams {
  limit?: number
  maxId?: string
  minId?: string
}

export interface GetMutesResult {
  accounts: MastodonAccount[]
  nextMaxId: string | null
  prevMinId: string | null
}

export const getMutes = async ({
  limit,
  maxId,
  minId
}: GetMutesParams = {}): Promise<GetMutesResult> => {
  const url = new URL(`${window.origin}/api/v1/mutes`)
  if (limit) url.searchParams.set('limit', `${limit}`)
  if (maxId) url.searchParams.set('max_id', maxId)
  if (minId) url.searchParams.set('min_id', minId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    return { accounts: [], nextMaxId: null, prevMinId: null }
  }

  const linkHeader = response.headers.get('Link')
  return {
    accounts: (await response.json()) as MastodonAccount[],
    nextMaxId: getCursorFromLinkHeader(linkHeader, 'next'),
    prevMinId: getCursorFromLinkHeader(linkHeader, 'prev')
  }
}

export interface RevokeConnectedAppParams {
  clientId: string
  actorId: string | null
}

// Revoke a connected app / SSO sign-in grant for the given actor.
export const revokeConnectedApp = async ({
  clientId,
  actorId
}: RevokeConnectedAppParams): Promise<boolean> => {
  const query = actorId ? `?actorId=${encodeURIComponent(actorId)}` : ''
  const response = await fetch(
    `/api/v1/accounts/connected-apps/${encodeURIComponent(clientId)}${query}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
  return response.ok
}

export interface GetActorStatusesParams {
  actorId: string
  pageUrl?: string | null
}

export interface GetActorStatusesResult {
  statuses: Status[]
  statusesCount: number
  nextPageUrl: string | null
  prevPageUrl: string | null
}

export const getActorStatuses = async ({
  actorId,
  pageUrl
}: GetActorStatusesParams): Promise<GetActorStatusesResult> => {
  const path = `/api/v1/accounts/${toIdPathSegment(actorId)}/remote-statuses`
  const url = new URL(`${window.origin}${path}`)
  if (pageUrl) {
    url.searchParams.append('page_url', pageUrl)
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    throw new Error(`Failed to load profile posts: ${response.status}`)
  }

  return (await response.json()) as GetActorStatusesResult
}

export interface GetAccountStatusesPageParams {
  actorId: string
  // Absent for the newest page.
  maxStatusId?: string
  // Only posts with a processed fitness activity (the profile's Fitness tab).
  onlyFitness?: boolean
  // A merged profile's network; the route ignores it for any other profile.
  network?: ProfileNetwork
}

export interface GetAccountStatusesPageResult {
  statuses: Status[]
  nextMaxStatusId: string | null
  /**
   * The page's statuses that belong on the profile's Replies tab (the server
   * decides it from each self-reply chain's first post); the rest are Posts.
   */
  repliesTabStatusIds: string[]
  /**
   * Parent previews for the page's replies, scoped to the viewer, as the home
   * and list timelines' payloads carry. Absent for a remote account.
   */
  context?: TimelineContext
}

// A local account's posts, one page older than `maxStatusId`, the way
// Mastodon's web profile pages `GET /api/v1/accounts/:id/statuses` with
// `max_id`. The app's own format hands back the next cursor in the body.
export const getAccountStatusesPage = async ({
  actorId,
  maxStatusId,
  onlyFitness,
  network
}: GetAccountStatusesPageParams): Promise<GetAccountStatusesPageResult> => {
  const path = `/api/v1/accounts/${toIdPathSegment(actorId)}/statuses`
  const url = new URL(`${window.origin}${path}`)
  url.searchParams.append('format', 'activities_next')
  if (maxStatusId) url.searchParams.append('max_id', maxStatusId)
  if (onlyFitness) url.searchParams.append('only_fitness', 'true')
  if (network) url.searchParams.append('network', network)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (response.status !== 200) {
    throw new Error(`Failed to load account posts: ${response.status}`)
  }

  const data = await response.json()
  return {
    statuses: data.statuses as Status[],
    nextMaxStatusId: data.nextMaxStatusId ?? null,
    repliesTabStatusIds: Array.isArray(data.repliesTabStatusIds)
      ? (data.repliesTabStatusIds as string[])
      : [],
    ...(data.context?.ancestorsById
      ? { context: data.context as TimelineContext }
      : {})
  }
}

export interface DeleteSessionParams {
  // `sessions.id`, never the session token.
  id: string
}

export const deleteSession = async ({
  id
}: DeleteSessionParams): Promise<boolean> => {
  const path = `/api/v1/accounts/sessions/${encodeURIComponent(id)}`
  const response = await fetch(path, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  if (response.status !== 200) return false
  return true
}

// Revoke every session for the account except the current device.
export const revokeOtherSessions = async (): Promise<boolean> => {
  const response = await fetch('/api/v1/accounts/sessions', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json'
    }
  })
  return response.ok
}

export interface GetBlueskyFollowListPageParams {
  // The Bluesky account's actor id (or any id the API resolves).
  accountId: string
  direction: 'followers' | 'following'
  maxId: string
}

export interface GetBlueskyFollowListPageResult {
  accounts: ActorProfile[]
  blockedActorIds: string[]
  nextMaxId: string | null
}

// The next page of a Bluesky account's followers or following, read live
// from Bluesky by `GET /api/v1/accounts/:id/followers|following`. Throws with
// the route's message when Bluesky does not answer.
export const getBlueskyFollowListPage = async ({
  accountId,
  direction,
  maxId
}: GetBlueskyFollowListPageParams): Promise<GetBlueskyFollowListPageResult> => {
  const url = new URL(
    `${window.origin}/api/v1/accounts/${toIdPathSegment(accountId)}/${direction}`
  )
  url.searchParams.append('format', 'activities_next')
  url.searchParams.append('limit', '50')
  url.searchParams.append('max_id', maxId)
  const response = await fetch(url.toString(), {
    headers: { Accept: 'application/json' }
  })
  if (response.status !== 200) {
    await throwApiError(response, `Failed to load ${direction}`)
  }
  const data = await response.json()
  return {
    accounts: Array.isArray(data.accounts) ? data.accounts : [],
    blockedActorIds: Array.isArray(data.blockedActorIds)
      ? data.blockedActorIds
      : [],
    nextMaxId: typeof data.nextMaxId === 'string' ? data.nextMaxId : null
  }
}
