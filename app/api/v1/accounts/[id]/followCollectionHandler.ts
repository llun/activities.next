import { SpanStatusCode, trace } from '@opentelemetry/api'
import { NextRequest } from 'next/server'
import { z } from 'zod'

import { getFollowListBlockedActorIds } from '@/app/(timeline)/[actor]/getFollowListBlockedActorIds'
import { Database } from '@/lib/database/types'
import { areFollowListsHidden } from '@/lib/services/accounts/followListsHidden'
import {
  type BlueskyGraphDirection,
  blueskyDidOf,
  canReadBlueskyGraph,
  decodeBlueskyGraphCursor,
  encodeBlueskyGraphCursor,
  getBlueskyGraphPage,
  isBlueskyGraphCursor
} from '@/lib/services/bluesky/graph'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActorSafe } from '@/lib/services/federation/getFederationSigningActor'
import { headerHost } from '@/lib/services/guards/headerHost'
import {
  RemoteFollowField,
  getRemoteFollowCollectionPage
} from '@/lib/services/mastodon/remoteFollowCollection'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import { TimelineFormat } from '@/lib/services/timelines/const'
import { Actor, ActorProfile } from '@/lib/types/domain/actor'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { clampedLimit } from '@/lib/utils/clampedLimit'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { buildPaginationLinkHeader } from '@/lib/utils/paginationLinkHeader'
import { ERROR_400, apiCorsError, apiResponse } from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'

// Shared handler for GET /api/v1/accounts/:id/following and /followers.
// https://docs.joinmastodon.org/methods/accounts/#following
// https://docs.joinmastodon.org/methods/accounts/#followers
//
// Public with optional auth. Paginated with Mastodon id cursors + Link
// headers, mirroring the accounts/:id/statuses route.
//
// A LOCAL actor's list is the `follows` table, and the cursor is the follow-row
// id (the column getFollowing/getFollowers paginate on), not the account id.
//
// A REMOTE actor's list is read live from the collection its own server
// publishes — see `lib/services/mastodon/remoteFollowCollection.ts` — because
// the `follows` table only holds relationships this instance took part in,
// which for a remote actor is one local follower and nothing followed. On that
// path the cursor is the remote page URL: `max_id` carries the page's `next`,
// `min_id` its `prev`, so an unmodified Mastodon client paginates by sending
// the Link header's value straight back. When the remote is consulted, a
// cursor that parses as a URL is accepted only for a page of THAT actor's
// collection (the service applies the same `isCollectionPageUrl` check
// `remote-statuses` applies to its `page_url`) and is a 400 otherwise. On the
// local path — a local actor, or any of the fallbacks below — a URL cursor is
// ignored and the first local page served, because it names nothing among the
// follow-row ids that path paginates on; a cursor that is not a URL is such a
// row id.
//
// The remote read is only made for a signed-in viewer. The route is public,
// and each page can cost a signed fetch per unknown actor on it, so an
// anonymous caller gets the local rows exactly as before — the same line
// `search` and `accounts/lookup` draw around `resolve=true`. Every failure on
// the remote path (blocked domain, unreachable server, hidden collection)
// also falls back to the local rows, so today's behaviour is the floor.
//
// A LOCAL actor who set `hide_collections` answers an empty list to everyone
// but themselves, as Mastodon does.
//
// A BLUESKY account's list is read live from the AppView for a signed-in
// caller `canReadBlueskyGraph` allows (lib/services/bluesky/graph.ts); anyone
// else gets the local rows as before. Its `max_id` is an opaque cursor naming
// the DID and list it was issued for, refused (400) on any other; the `Link`
// header has `rel="next"` only. A failed read is 503, an exhausted budget of
// the viewer's account 429, never an empty list. `format=activities_next` (the
// web list's Load more) answers `{ accounts, blockedActorIds, nextMaxId }`
// instead, with the app's own account shape. A request that is paging a live
// list (a Bluesky cursor, or that format) when the read is no longer allowed
// (the account was taken down meanwhile) is 503 too, never the local rows
// read as the list's end.

export const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]

const FollowCollectionQueryParams = z.object({
  max_id: z.string().optional(),
  since_id: z.string().optional(),
  min_id: z.string().optional(),
  limit: clampedLimit(80, 40),
  format: TimelineFormat.optional()
})

interface HandleParams {
  req: NextRequest
  database: Database
  currentActor: Actor | null
  encodedAccountId: string | undefined
  field: RemoteFollowField
}

const isUrlCursor = (cursor: string | undefined): cursor is string => {
  if (!cursor) return false
  try {
    const url = new URL(cursor)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

const getLocalFollows = async (
  database: Database,
  field: RemoteFollowField,
  actorId: string,
  cursors: {
    limit: number
    maxId?: string
    minId?: string
    sinceId?: string
  }
) => {
  const follows =
    field === 'following'
      ? await database.getFollowing({ actorId, ...cursors })
      : await database.getFollowers({ targetActorId: actorId, ...cursors })
  return follows.map((follow) => ({
    id: follow.id,
    accountId: field === 'following' ? follow.targetActorId : follow.actorId
  }))
}

export const handleFollowCollectionRequest = async ({
  req,
  database,
  currentActor,
  encodedAccountId,
  field
}: HandleParams) => {
  if (!encodedAccountId) return apiCorsError(req, CORS_HEADERS, 400)

  const id = await resolveActorIdParam(database, encodedAccountId)
  // Bluesky accounts are shown to signed-in viewers only, matching
  // GET /api/v1/accounts/:id.
  if (!currentActor && isBlueskyId(id)) {
    return apiCorsError(req, CORS_HEADERS, 404)
  }
  const actor = await database.getActorFromId({ id })
  if (!actor) return apiCorsError(req, CORS_HEADERS, 404)

  const url = new URL(req.url)
  const parsed = FollowCollectionQueryParams.safeParse(
    Object.fromEntries(url.searchParams.entries())
  )
  if (!parsed.success) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: ERROR_400,
      responseStatusCode: 400
    })
  }
  const {
    limit,
    max_id: maxId,
    min_id: minId,
    since_id: sinceId,
    format
  } = parsed.data

  // Percent-encoded: the router hands the id over already decoded, and the
  // resolver accepts a raw http(s) URI as an id form, so the raw value would
  // emit a Link URL that does not route back here.
  const path = `/api/v1/accounts/${encodeURIComponent(encodedAccountId)}/${field}`
  const host = headerHost(req.headers)

  const isLocalActor = Boolean(actor.privateKey)
  const pageUrl = isUrlCursor(maxId)
    ? maxId
    : isUrlCursor(minId)
      ? minId
      : undefined

  if (
    currentActor &&
    isBlueskyId(actor.id) &&
    (await canReadBlueskyGraph(database, currentActor, actor))
  ) {
    return serveBlueskyGraph({
      req,
      database,
      viewer: currentActor,
      target: actor,
      direction: field,
      maxId,
      limit,
      format,
      host,
      path
    })
  }

  if (
    isBlueskyId(actor.id) &&
    (format === TimelineFormat.enum.activities_next ||
      (maxId !== undefined && isBlueskyGraphCursor(maxId)))
  ) {
    return blueskyUnavailable(req)
  }

  if (!isLocalActor && !isBlueskyId(actor.id) && currentActor) {
    const remote = await serveRemoteCollection({
      req,
      database,
      currentActor,
      actorId: actor.id,
      field,
      pageUrl,
      limit,
      host,
      path
    })
    if (remote) return remote
  }

  // Mastodon answers an empty list, not an error, for lists their owner hides.
  if (await areFollowListsHidden(database, actor.id, currentActor?.id)) {
    return apiResponse({ req, allowedMethods: CORS_HEADERS, data: [] })
  }

  // A remote page URL is meaningless against the follow-row ids the local path
  // paginates on: it is either a client re-sending a Link cursor to a
  // now-anonymous session, or one for a collection this instance could not
  // read this time. Serve the first local page rather than compare a URL
  // against row ids.
  const localCursors = {
    limit,
    maxId: isUrlCursor(maxId) ? undefined : maxId,
    minId: isUrlCursor(minId) ? undefined : minId,
    sinceId: isUrlCursor(sinceId) ? undefined : sinceId
  }
  const orderedFollows = await getLocalFollows(
    database,
    field,
    actor.id,
    localCursors
  )

  // Batch-hydrate the accounts in a single query, then re-order to match
  // orderedFollows (getMastodonActorsFromIds does not guarantee order).
  const accountsById = new Map(
    (
      await database.getMastodonActorsFromIds({
        ids: orderedFollows.map((follow) => follow.accountId),
        signedIn: Boolean(currentActor)
      })
    ).map((account) => [account.url, account])
  )
  const accounts = orderedFollows
    .map((follow) => accountsById.get(follow.accountId))
    .filter((account): account is NonNullable<typeof account> =>
      Boolean(account)
    )

  const additionalHeaders = buildPaginationLinkHeader({
    host,
    path,
    limit,
    nextMaxId:
      orderedFollows.length > 0
        ? orderedFollows[orderedFollows.length - 1].id
        : null,
    prevMinId: orderedFollows.length > 0 ? orderedFollows[0].id : null
  })

  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: accounts,
    additionalHeaders
  })
}

// The remote branch. Answers null wherever the local rows should be served
// instead; the one non-null failure is a URL cursor that does not belong to
// this actor's collection, which is a client error rather than a fallback.
const serveRemoteCollection = async ({
  req,
  database,
  currentActor,
  actorId,
  field,
  pageUrl,
  limit,
  host,
  path
}: {
  req: NextRequest
  database: Database
  currentActor: Actor
  actorId: string
  field: RemoteFollowField
  pageUrl: string | undefined
  limit: number
  host: string | null | undefined
  path: string
}): Promise<Response | null> => {
  try {
    // Server-to-server fetches are signed by the headless instance actor,
    // never the viewer's actor; a missing signer degrades to an unsigned
    // fetch. Domain policy applies to every live-fetch surface, and is checked
    // here per request rather than inside the cached read so a newly blocked
    // domain is refused at once.
    const [canFederate, signingActor] = await Promise.all([
      canFederateWithDomain(database, actorId),
      getFederationSigningActorSafe(
        database,
        `for remote account ${field}`,
        currentActor
      )
    ])
    if (!canFederate) return null

    const result = await getRemoteFollowCollectionPage({
      database,
      actorId,
      field,
      signingActor,
      pageUrl
    })
    if (result.status === 'unavailable') return null
    if (result.status === 'invalid-page') {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: result.page.accounts,
      additionalHeaders: buildPaginationLinkHeader({
        host,
        path,
        limit,
        nextMaxId: result.page.nextPageUrl,
        prevMinId: result.page.prevPageUrl
      })
    })
  } catch (error) {
    const span = trace.getActiveSpan()
    if (span) {
      span.recordException(
        error instanceof Error ? error : new Error(String(error))
      )
      span.setStatus({ code: SpanStatusCode.ERROR })
    }
    logger.warn({
      message: `Failed to read remote actor ${field} collection; serving local rows`,
      actorId,
      err: toLoggableError(error)
    })
    return null
  }
}

const blueskyUnavailable = (req: NextRequest) =>
  apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: { error: "Bluesky isn't answering right now" },
    responseStatusCode: 503
  })

const serveBlueskyGraph = async ({
  req,
  database,
  viewer,
  target,
  direction,
  maxId,
  limit,
  format,
  host,
  path
}: {
  req: NextRequest
  database: Database
  viewer: Actor
  target: Actor
  direction: BlueskyGraphDirection
  maxId: string | undefined
  limit: number
  format: TimelineFormat | undefined
  host: string | null | undefined
  path: string
}): Promise<Response> => {
  const did = blueskyDidOf(target.id)
  const cursor =
    maxId && did
      ? decodeBlueskyGraphCursor(maxId, { did, direction })
      : undefined
  if (!did || cursor === null) {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: ERROR_400,
      responseStatusCode: 400
    })
  }
  const page = await getBlueskyGraphPage(database, viewer, {
    target,
    direction,
    cursor,
    limit
  })
  if (page.status === 'unavailable') return blueskyUnavailable(req)
  if (page.status === 'rate-limited') {
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        error: 'Too many Bluesky list reads. Try again in a few minutes.'
      },
      responseStatusCode: 429
    })
  }
  const nextMaxId = page.cursor
    ? encodeBlueskyGraphCursor({ did, direction, cursor: page.cursor })
    : null

  if (format === TimelineFormat.enum.activities_next) {
    const actorById = new Map(
      (await database.getActorsFromIds({ ids: page.actorIds })).map((actor) => [
        actor.id,
        actor
      ])
    )
    const accounts = page.actorIds.flatMap((id) => {
      const actor = actorById.get(id)
      return actor ? [ActorProfile.parse(actor)] : []
    })
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: {
        accounts,
        blockedActorIds: await getFollowListBlockedActorIds(
          database,
          viewer.id,
          accounts
        ),
        nextMaxId
      }
    })
  }

  const accountsById = new Map(
    (
      await database.getMastodonActorsFromIds({
        ids: page.actorIds,
        signedIn: true
      })
    ).map((account) => [account.url, account])
  )
  return apiResponse({
    req,
    allowedMethods: CORS_HEADERS,
    data: page.actorIds.flatMap((id) => {
      const account = accountsById.get(id)
      return account ? [account] : []
    }),
    additionalHeaders: buildPaginationLinkHeader({
      host,
      path,
      limit,
      nextMaxId
    })
  })
}
